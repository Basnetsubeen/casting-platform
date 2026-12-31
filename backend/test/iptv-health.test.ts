import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { ProbeHealth } from "../src/iptv/health.js";
import { registerIptvRoutes } from "../src/iptv/routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const T0 = Date.parse("2026-12-12T12:00:00Z");
const iso = (agoMin: number) => new Date(T0 - agoMin * 60_000).toISOString();
const P = "udp://239.1.1.5:1234";
const B = "udp://239.1.1.6:1234";
const reading = (status: "healthy" | "unhealthy", ago = 1) => ({ status, checkedAt: iso(ago) });

async function health(results: Record<string, unknown>, now = T0) {
  const h = new ProbeHealth({ socketPath: "/x", now: () => now, fetchResults: async () => ({ results }) as never });
  await h.poll();
  return h;
}

it("preferred rules", async () => {
  expect((await health({ [P]: reading("unhealthy"), [B]: reading("healthy") })).view({ source: P, backupSource: B }).preferred).toBe("backup");
  expect((await health({ [P]: reading("unhealthy"), [B]: reading("unhealthy") })).view({ source: P, backupSource: B }).preferred).toBe("primary");
  expect((await health({ [P]: reading("unhealthy") })).view({ source: P, backupSource: null }).preferred).toBe("primary");
  const old = (await health({ [P]: reading("unhealthy", 16), [B]: reading("healthy") })).view({ source: P, backupSource: B });
  expect(old.primary.status).toBe("unchecked");
  expect(old.preferred).toBe("primary");
});

it("probe failures never block", async () => {
  let now = T0;
  for (const fetchResults of [async () => { throw new Error("down"); }, () => new Promise<never>(() => {}), async () => "garbage" as never]) {
    const h = new ProbeHealth({ socketPath: "/x", now: () => now, fetchResults });
    const channels = { findMany: vi.fn(async () => [{ id: "c1", number: 1, name: "A", kind: "TV", source: P, backupSource: B, isActive: true }]) };
    const { app, tokenFor } = await buildTestApp((a) => registerIptvRoutes(a, { iptvChannel: channels, siteConfig: { findUnique: async () => null } } as unknown as PrismaClient, h));
    const t = Date.now();
    await h.poll();
    const res = await app.inject({ method: "GET", url: "/api/admin/iptv/channels", headers: bearer((await tokenFor("CONTENT_EDITOR")).token) });
    expect(Date.now() - t).toBeLessThan(2500);
    expect(res.statusCode).toBe(200);
    expect(res.json().channels[0].health.primary.status).toBe("unchecked");
    expect(h.probeStale()).toBe(false);
    now += 15 * 60_000 + 1;
    expect(h.probeStale()).toBe(true);
    const pub = await app.inject({ method: "GET", url: "/api/iptv/channels" });
    expect(pub.json()[0].preferred).toBe("primary");
    now = T0;
  }
}, 15_000);

it("refreshTargets sends active sources, backups and the saved interface", async () => {
  const pushTargets = vi.fn(async () => {});
  const findMany = vi.fn(async () => [{ source: P, backupSource: B, kind:"TV" }, { source: "udp://239.1.1.7:1", backupSource: null }]);
  const { dbTargets } = await import("../src/iptv/health.js");
  const db = { iptvChannel: { findMany }, siteConfig: { findUnique: async () => ({ payload: { interfaceName: "eth1" } }) } } as unknown as PrismaClient;
  await new ProbeHealth({ socketPath: "/x", loadTargets: dbTargets(db), pushTargets }).refreshTargets();
  expect(findMany.mock.calls[0][0].where).toEqual({ isActive: true });
  expect(pushTargets).toHaveBeenCalledWith({ interfaceName: "eth1", pairs:[[P,B,"TV"]], sources: [P, B, "udp://239.1.1.7:1"] });
});

it("poll re-pushes targets when the probe came back empty", async () => {
  const pushTargets = vi.fn(async () => {});
  const targets = { interfaceName: null, sources: [P] };
  const h = new ProbeHealth({ socketPath: "/x", now: () => T0, loadTargets: async () => targets, pushTargets, fetchResults: async () => ({ results: {} }) as never });
  await h.refreshTargets();
  expect(pushTargets).toHaveBeenCalledTimes(1);
  await h.poll();
  expect(pushTargets).toHaveBeenCalledTimes(2);
});

it("poll trusts the probe's target count: an unfinished first sweep is not a restart", async () => {
  const pushTargets = vi.fn(async () => {});
  let targetCount = 1;
  const h = new ProbeHealth({ socketPath: "/x", now: () => T0, loadTargets: async () => ({ interfaceName: null, sources: [P] }), pushTargets, fetchResults: async () => ({ results: {}, targetCount }) as never });
  await h.refreshTargets();
  await h.poll();
  expect(pushTargets).toHaveBeenCalledTimes(1);
  targetCount = 0; // the probe restarted and lost its list
  await h.poll();
  expect(pushTargets).toHaveBeenCalledTimes(2);
});

it("poll pushes targets once the probe comes up after a failed first push", async () => {
  let up = false;
  const pushTargets = vi.fn(async () => { if (!up) throw new Error("down"); });
  const h = new ProbeHealth({ socketPath: "/x", now: () => T0, loadTargets: async () => ({ interfaceName: null, sources: [P] }), pushTargets, fetchResults: async () => ({ results: { [P]: reading("healthy") } }) as never });
  await h.refreshTargets();
  up = true;
  await h.poll();
  expect(pushTargets).toHaveBeenCalledTimes(2);
  await h.poll();
  expect(pushTargets).toHaveBeenCalledTimes(2);
});

it("overlapping refreshTargets: the last push carries the newest sources", async () => {
  let reads = 0;
  const current = [[P], [P, B]];
  const pushed: string[][] = [];
  const h = new ProbeHealth({
    socketPath: "/x",
    loadTargets: async () => {
      const n = reads++;
      const snapshot = current[Math.min(n, 1)];
      if (n === 0) await new Promise((r) => setTimeout(r, 50)); // slow first read
      return { interfaceName: null, sources: snapshot };
    },
    pushTargets: async (t) => { pushed.push(t.sources); },
  });
  await Promise.all([h.refreshTargets(), h.refreshTargets()]);
  expect(pushed.at(-1)).toEqual([P, B]);
});

it("outsideLg keeps formats and lists qualifying sources", async () => {
  const h = await health({ [P]: { ...reading("healthy"), video: "h264", audio: "mp2" }, [B]: { ...reading("healthy"), video: "mpeg2" } });
  const o = h.outsideLg({ kind: "TV", source: P, backupSource: B, convert: false });
  expect(o.playsOn).toBe("all");
  expect(o.order).toEqual([P]);
  expect(o.aac(P)).toBe(false);
  expect(h.outsideLg({ kind: "TV", source: "udp://239.9.9.9:1", backupSource: null, convert: false })).toMatchObject({ playsOn: "unchecked", order: [] });
});

it("keeps the sound tracks of a channel with several", async () => {
  const eng = { pid: 257, language: "eng", described: false }, fra = { pid: 258, language: "fra", described: false };
  const h = await health({ [P]: { ...reading("healthy"), video: "h264", audio: "mp2", tracks: [eng, fra] }, [B]: { ...reading("healthy"), video: "h264", audio: "mp2", tracks: [eng] } });
  const o = h.outsideLg({ kind: "TV", source: P, backupSource: B, convert: false });
  expect([o.tracks(P), o.tracks(B), o.tracks("udp://239.9.9.9:1")]).toEqual([[eng, fra], [], []]);
});

it("keeps the subtitles, also with a single sound track", async () => {
  const eng = { pid: 257, language: "eng", described: false }, words = { pid: 300, language: "eng", kind: "dvb", page: 1, extra: 1, deaf: false };
  const h = await health({ [P]: { ...reading("healthy"), video: "h264", audio: "mp2", tracks: [eng], subtitles: [words] }, [B]: { ...reading("healthy"), video: "h264", audio: "mp2" } });
  const o = h.outsideLg({ kind: "TV", source: P, backupSource: B, convert: false });
  expect([o.tracks(P), o.tracks(B)]).toEqual([[words], []]);
});

it("start order puts qualifying healthy sources first", async () => {
  const h = await health({ [P]: { ...reading("unhealthy"), video: "h264", audio: "aac" }, [B]: { ...reading("healthy"), video: "h264", audio: "aac" } });
  const o = h.outsideLg({ kind: "TV", source: P, backupSource: B, convert: false });
  expect(o.order).toEqual([B, P]);
  expect(o.aac(B)).toBe(true);
});

it("formats outlive the 15 minute health rule", async () => {
  const h = await health({ [P]: { ...reading("healthy", 30), video: "h264", audio: "aac" } });
  expect(h.view({ source: P, backupSource: null }).primary.status).toBe("unchecked");
  expect(h.outsideLg({ kind: "TV", source: P, backupSource: null, convert: false }).order).toEqual([P]);
});

it("a poll with empty results (probe restarted) keeps the known formats", async () => {
  let results: Record<string, unknown> = { [P]: { ...reading("healthy"), video: "h264", audio: "aac" } };
  const h = new ProbeHealth({ socketPath: "/x", now: () => T0, fetchResults: async () => ({ results }) as never });
  await h.poll();
  results = {};
  await h.poll();
  expect(h.outsideLg({ kind: "TV", source: P, backupSource: null, convert: false })).toMatchObject({ playsOn: "all", order: [P] });
});

it("a source no longer among the pushed targets loses its format", async () => {
  let sources = [P, B];
  const h = new ProbeHealth({
    socketPath: "/x", now: () => T0, loadTargets: async () => ({ interfaceName: null, sources }), pushTargets: async () => {},
    fetchResults: async () => ({ results: { [P]: { ...reading("healthy"), video: "h264", audio: "aac" }, [B]: { ...reading("healthy"), video: "h264", audio: "aac" } }, targetCount: 2 }) as never,
  });
  await h.refreshTargets();
  await h.poll();
  sources = [P];
  await h.refreshTargets();
  expect(h.outsideLg({ kind: "TV", source: B, backupSource: null, convert: false }).playsOn).toBe("unchecked");
  expect(h.outsideLg({ kind: "TV", source: P, backupSource: null, convert: false }).playsOn).toBe("all");
});

it("a poll answer that was already on its way does not bring a pruned source's format back", async () => {
  let sources = [P, B];
  const full = { results: { [P]: { ...reading("healthy"), video: "h264", audio: "aac" }, [B]: { ...reading("healthy"), video: "h264", audio: "aac" } }, targetCount: 2 };
  let answer: () => unknown = () => ({ results: {}, targetCount: 2 });
  const h = new ProbeHealth({
    socketPath: "/x", now: () => T0, loadTargets: async () => ({ interfaceName: null, sources }), pushTargets: async () => {},
    fetchResults: async () => answer() as never,
  });
  await h.refreshTargets();
  sources = [P];
  await h.refreshTargets(); // B is pruned from the lineup
  answer = () => full; // the older answer (still listing B) lands afterwards
  await h.poll();
  expect(h.outsideLg({ kind: "TV", source: B, backupSource: null, convert: false }).playsOn).toBe("unchecked");
  expect(h.outsideLg({ kind: "TV", source: P, backupSource: null, convert: false }).playsOn).toBe("all");
});

describe("conversion", () => {
  const out = (h: ProbeHealth, c: { source: string; backupSource: string | null; convert: boolean; kind?: "TV" | "RADIO" }) => h.outsideLg({ kind: "TV", ...c });

  it("an MPEG-2 channel with conversion on plays everywhere, converted", async () => {
    const h = await health({ [P]: { ...reading("healthy"), video: "mpeg2", audio: "mp2" } });
    const o = out(h, { source: P, backupSource: null, convert: true });
    expect(o).toMatchObject({ playsOn: "all-converted", order: [P] });
    expect(o.convert(P)).toBe(true);
  });

  it("an H.264 backup wins over an MPEG-2 primary", async () => {
    const h = await health({ [P]: { ...reading("healthy"), video: "mpeg2", audio: "aac" }, [B]: { ...reading("healthy"), video: "h264", audio: "aac" } });
    const o = out(h, { source: P, backupSource: B, convert: true });
    expect(o.playsOn).toBe("all");
    expect(o.order[0]).toBe(B);
    expect(o.convert(B)).toBe(false);
  });

  it("copy sources come first, then convertible, health-ranked within each", async () => {
    const C = "udp://239.1.1.7:1234";
    const h = await health({ [P]: { ...reading("healthy"), video: "mpeg2" }, [B]: { ...reading("unhealthy"), video: "h264" }, [C]: { ...reading("healthy"), video: "h265" } });
    // primary is convertible, backup copies even though unhealthy
    const o = out(h, { source: P, backupSource: B, convert: true });
    expect(o.order).toEqual([B, P]);
    expect(o.convert(P)).toBe(true);
    expect(out(h, { source: C, backupSource: P, convert: true }).order).toEqual([C, P]);
  });

  it("cap 0 makes convertible channels LG-only", async () => {
    const h = await health({ [P]: { ...reading("healthy"), video: "mpeg2" }, [B]: { ...reading("healthy"), video: "h265" } });
    expect(out(h, { source: P, backupSource: null, convert: false })).toMatchObject({ playsOn: "lg-only-mpeg2-off", order: [] });
    expect(out(h, { source: B, backupSource: null, convert: false })).toMatchObject({ playsOn: "lg-only-h265-off", order: [] });
  });

  it("unknown video never converts", async () => {
    const h = await health({ [P]: { ...reading("healthy"), video: "other" } });
    expect(out(h, { source: P, backupSource: null, convert: true })).toMatchObject({ playsOn: "lg-only-unknown", order: [] });
  });

  it("radio unchanged", async () => {
    const h = await health({ [P]: { ...reading("healthy"), video: "none", audio: "mp2" }, [B]: { ...reading("healthy"), video: "mpeg2", audio: "other" } });
    expect(out(h, { kind: "RADIO", source: P, backupSource: null, convert: true })).toMatchObject({ playsOn: "all", order: [P] });
    expect(out(h, { kind: "RADIO", source: B, backupSource: null, convert: true })).toMatchObject({ playsOn: "lg-only-mpeg2", order: [] });
  });
});

it("does not route viewers using future-dated signal reports", async () => {
  const probe = await health({ [P]: reading("unhealthy", -30), [B]: reading("healthy") });
  expect(probe.view({ source:P, backupSource:B }).primary.status).toBe("unchecked");
});

const clear={method:"RTP",packets:200,missing:0,lossPct:0,jitterMs:2,picture:"moving",sound:"present"};
const channel={kind:"TV" as const,source:P,backupSource:B,convert:true};
it.each([
  [{picture:"black"},"Black screen"],
  [{picture:"frozen"},"Frozen video"],
  [{sound:"silent"},"Audio silence"],
  [{sound:"absent"},"Missing audio"],
  [{missing:5,lossPct:2.44},"Packet loss"],
  [{jitterMs:45},"High jitter"],
] as const)("requires independent evidence and a verified alternate for %s",async(fault,label)=>{
  let now=T0;
  let checked=T0;
  let other:object=clear;
  let found=true;
  const sample=(quality:object,video:"h264"|"mpeg2")=>({quality,checkedAt:new Date(checked).toISOString(),status:"healthy" as const,video,audio:"aac" as const});
  const h=new ProbeHealth({socketPath:"",now:()=>now,fetchResults:async()=>({interfaceFound:found,results:{
    [P]:sample({...clear,...fault},"h264"),[B]:sample(other,"mpeg2"),
  }})});
  await h.poll();await h.poll();
  expect(h.view(channel).qualitySwitch).toBeUndefined();
  expect(h.view(channel).primary.quality?.faults).toEqual([label]);
  now=checked+=30000;
  await h.poll();
  expect(h.view(channel).qualitySwitch).toBe("backup");
  expect(h.outsideLg(channel).order).toEqual([B,P]);
  expect(h.outsideLg({...channel,convert:false}).order).toEqual([P]);
  now+=31000;
  expect(h.view(channel).qualitySwitch).toBeUndefined();
  now+=61000;
  await h.poll();
  expect(h.view(channel).qualitySwitch).toBeUndefined();
  for(other of [{...clear,picture:"unchecked"},{...clear,sound:"silent"},{...clear,lossPct:0.6},{}]){
    now=checked=now+30000;await h.poll();
    expect(h.view(channel).qualitySwitch).toBeUndefined();
  }
  found=false;other=clear;now=checked=now+30000;await h.poll();
  expect(h.view(channel).qualitySwitch).toBeUndefined();
});

it("ignores absent pictures for radio, switches away from a silent standby and resets on recovery",async()=>{
  let now=T0;
  let sound="silent";
  const feed=(sound:string)=>({quality:{...clear,picture:"absent",sound},checkedAt:new Date(now).toISOString(),status:"healthy" as const});
  const h=new ProbeHealth({socketPath:"",now:()=>now,fetchResults:async()=>({interfaceFound:true,results:{[P]:feed("present"),[B]:feed(sound)}})});
  const radio={...channel,kind:"RADIO"};
  await h.poll();now+=30000;await h.poll();
  expect(h.view(radio).qualitySwitch).toBe("primary");
  expect(h.view(radio).primary.quality?.faults).toEqual([]);
  expect(h.view(channel).qualitySwitch).toBeUndefined();
  sound="present";now+=30000;await h.poll();
  expect(h.view(radio).qualitySwitch).toBeUndefined();
});

it("requests one priority check for the pair without confusing an audio-only channel with broken TV",async()=>{
  const recheck=vi.fn(async (_sources:string[])=>{});
  const feed=(picture:string)=>({...reading("healthy",0),quality:{...clear,picture}});
  const h=new ProbeHealth({socketPath:"",now:()=>T0,recheck,
    loadTargets:async()=>({interfaceName:"eth1",sources:[P,B,"radio","other"],pairs:[[P,B,"TV"],["radio","other","RADIO"]]}),
    pushTargets:async()=>{},fetchResults:async()=>({interfaceFound:true,results:{
      [P]:feed("frozen"),[B]:feed("moving"),radio:feed("absent"),other:feed("absent"),
    }})});
  await h.refreshTargets();
  await h.poll();await h.poll();
  expect(recheck.mock.calls).toEqual([[[P,B]]]);
});

it("uses two independently degraded transport intervals, never a single short spike",async()=>{
  const half={lossPct:2,missing:6,jitterMs:45};
  const feed=(quality:object)=>({...reading("healthy",0),quality});
  const h=async(halves:object[])=>{
    const probe=new ProbeHealth({socketPath:"",now:()=>T0,fetchResults:async()=>({interfaceFound:true,results:{
      [P]:feed({...clear,...half,halves}),[B]:feed(clear),
    }})});
    await probe.poll();
    return probe.view(channel);
  };
  expect((await h([half,half])).primary.quality?.confirmed).toEqual(["Packet loss","High jitter"]);
  expect((await h([half,half])).qualitySwitch).toBe("backup");
  expect((await h([half,clear])).qualitySwitch).toBeUndefined();
  expect((await h([half])).qualitySwitch).toBeUndefined();
});

it("binds compact signal lookups to the published pair, with expiry and guest isolation",async()=>{
  let now=Date.now();
  const row={...channel,id:"c1",name:"QA",number:1};
  const channels={findMany:vi.fn(async()=>[row])};
  const h=new ProbeHealth({socketPath:"",now:()=>now,fetchResults:async()=>({
    interfaceFound:true,results:{[P]:{status:"unhealthy",checkedAt:new Date(now).toISOString()},[B]:{status:"healthy",checkedAt:new Date(now).toISOString()}}})});
  const {app}=await buildTestApp(a=>registerIptvRoutes(a,{iptvChannel:channels,siteConfig:{findUnique:async()=>null}} as unknown as PrismaClient,h));
  try {
    await h.poll();
    const ref=async()=>"/api/iptv/signal/"+(await app.inject("/api/iptv/channels")).json()[0].signalId;
    const first=await ref();
    expect(first).toBe(await ref());
    expect((await app.inject(first)).json()).toEqual({switchTo:"backup"});
    expect((await app.inject({url:first,remoteAddress:"10.10.20.8"})).statusCode).toBe(403);
    expect(channels.findMany).toHaveBeenCalledTimes(2);
    row.source="udp://239.1.1.100:1234";
    const next=await ref();
    expect((await app.inject(first)).statusCode).toBe(404);
    vi.spyOn(Date,"now").mockReturnValue(now+80000);
    expect((await app.inject(next)).statusCode).toBe(404);
  } finally {vi.restoreAllMocks();await app.close();}
});

it("accepts two full intervals of simultaneous black and silence only with a healthy replacement",async()=>{
  const decision=async (blackoutMs:number,picture="black",sound="silent",alternate=clear)=>{
    const probe=new ProbeHealth({socketPath:"",now:()=>T0,fetchResults:async()=>({interfaceFound:true,results:{
      [P]:{...reading("healthy",0),quality:{...clear,picture,sound,blackoutMs}},
      [B]:{...reading("healthy",0),quality:alternate},
    }})});
    await probe.poll();
    return probe.view(channel).qualitySwitch;
  };
  expect(await decision(3500)).toBe("backup");
  expect(await decision(3499)).toBeUndefined();
  expect(await decision(3700,"moving")).toBeUndefined();
  expect(await decision(3900,"black","present")).toBeUndefined();
  expect(await decision(4000,"black","silent",{...clear,lossPct:3,missing:15})).toBeUndefined();
});

it("sleeps between idle sweeps, wakes on first tune-in and stops after playback",async()=>{
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  const targets={interfaceName:"eth1",sources:[P,B]};
  const full=vi.fn(async()=>({interfaceFound:true,targetCount:2,results:{}}));
  const h=new ProbeHealth({socketPath:"",loadTargets:async()=>targets,pushTargets:async()=>{},fetchResults:full});
  const live=vi.spyOn(h as any,"call").mockResolvedValue({interfaceFound:true,targetCount:2,results:{}});
  const ticks=vi.spyOn(h as any,"tick");
  try{
    h.start();h.start();
    await vi.advanceTimersByTimeAsync(59999);
    expect(full).toHaveBeenCalledTimes(6);
    expect(ticks).toHaveBeenCalledTimes(6);
    for(let i=0;i<700;i++) h.focus({source:P,backupSource:B});
    await vi.advanceTimersByTimeAsync(60);
    expect(live).toHaveBeenCalledTimes(1);
    expect(live.mock.calls[0]).toEqual(["/focus",{method:"POST",body:[P,B]}]);
    await vi.advanceTimersByTimeAsync(13000);
    const end=live.mock.calls.length;
    expect(end).toBeGreaterThanOrEqual(15);
    await vi.advanceTimersByTimeAsync(11000);
    expect(live).toHaveBeenCalledTimes(end);
    h.stop();expect(vi.getTimerCount()).toBe(0);
  }finally{h.stop();vi.useRealTimers();}
});

it("does not let a working focus endpoint mask missing lineup sweeps or stale sender identity",async()=>{
  let now=T0;
  const h=new ProbeHealth({socketPath:"",now:()=>now,fetchResults:async()=>({
    interfaceFound:true,results:{[P]:{...reading("healthy",0),senders:["10.1.2.3"]}}
  })});
  await h.poll();expect(h.senders(P)).toEqual(["10.1.2.3"]);
  now+=46000;
  vi.spyOn(h as any,"call").mockResolvedValue({interfaceFound:true,results:{[P]:{status:"healthy",checkedAt:new Date(now).toISOString()}}});
  await h.poll([P]);
  expect(h.probeStale()).toBe(true);
  expect(h.senders(P)).toEqual([]);
  await h.poll();expect(h.probeStale()).toBe(false);
});
