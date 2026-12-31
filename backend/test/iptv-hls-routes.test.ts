import { Experience } from "../src/alerts/experience.js";
import { Readable } from "node:stream";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { beforeEach, expect, it, vi } from "vitest";
import type { AllowEntry, PortalClient } from "../src/portal-client.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import type { HlsClient } from "../src/iptv/hls-client.js";
import { registerIptvPlayback } from "../src/iptv/playback.js";
import { registerIptvHls } from "../src/iptv/hls-routes.js";
import { noHealth, type ChannelHealth } from "../src/iptv/routes.js";
import { buildTestApp } from "./helpers.js";

const GUEST_IP = "10.10.20.37";
const TV_IP = "10.20.0.5";
const MAC = "aa:bb:cc:dd:ee:01";
const SIGN_IN = "Sign in to the hotel Wi-Fi to watch TV.";
const GUESTS = "Live TV is for hotel guests. Ask the front desk for a Wi-Fi code.";
const rows = [
  { id: "c1", number: 1, name: "News", kind: "TV", source: "udp://239.1.1.1:1234", backupSource: null, guideId: "news", isActive: true },
  { id: "c2", number: 2, name: "Old", kind: "TV", source: "udp://239.9.9.9:1234", backupSource: null, guideId: "old", isActive: true },
];
const playable = (c: { source: string }) => c.source.startsWith("udp://239.1.");
let plansOverride: ((c: { source: string }) => ReturnType<NonNullable<ChannelHealth["outsideLg"]>>) | null = null;
const health: ChannelHealth = {
  ...noHealth,
  outsideLg: (c) => plansOverride?.(c) ?? ({ playsOn: playable(c) ? "all" : "lg-only-mpeg2", order: [c.source], aac: () => true, convert: () => false }),
};
let settings: { phoneLiveTv: boolean };
const db = {
  iptvChannel: {
    findMany: vi.fn(async () => rows),
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => rows.find((r) => r.id === where.id) ?? null),
  },
  siteConfig: { findUnique: async () => ({ id: "iptv", payload: settings }) },
  iptvGuideProgramme: {
    findMany: vi.fn(async () => [
      { guideId: "news", startsAt: new Date(), endsAt: new Date(Date.now() + 3600_000), title: "N", description: null },
      { guideId: "old", startsAt: new Date(), endsAt: new Date(Date.now() + 3600_000), title: "O", description: null },
    ]),
  },
};
const hls = {
  prefer: vi.fn(async () => true),
  status: vi.fn(async () => ({channels:[{id:"c1",state:"failed"}]})),
  start: vi.fn(async () => "started"),
  stop: vi.fn(async () => {}),
  fetchFile: vi.fn(async () => ({ status: 200, headers: { "content-type": "application/vnd.apple.mpegurl" }, body: Readable.from(["#EXTM3U\n"]) })),
};
class FakePortal implements PortalClient {
  async putAllowlist(_e: AllowEntry[]) {}
  async counters() { return []; }
  async lookup(ip: string) { return ip === GUEST_IP ? MAC : null; }
  async health() { return { ok: true, applied: true }; }
}

let routes: ReturnType<typeof registerIptvHls>;
let app: FastifyInstance;
let store: MemoryWifiStore;
let t: number;
beforeEach(async () => {
  vi.clearAllMocks();
  settings = { phoneLiveTv: true };
  plansOverride = null;
  t = Date.parse("2026-12-13T12:00:00Z");
  store = new MemoryWifiStore();
  ({ app } = await buildTestApp((a) => {
    a.decorate("wifi", store);
    a.decorate("portal", new FakePortal());
    registerIptvPlayback(a,db as unknown as PrismaClient,health);
    routes = registerIptvHls(a, db as unknown as PrismaClient, health, hls as unknown as HlsClient, { now: () => t });
  }));
});
const session = (method: "TERMS" | "CODE") => store.startSession({
  mac: MAC, ip: GUEST_IP, method, planId: "p", codeId: null, downKbps: 1, upKbps: 1, startedAt: new Date(), expiresAt: new Date(Date.now() + 3600_000),
});
const watch = (remoteAddress: string, channelId = "c1") => app.inject({ method: "POST", url: "/api/iptv/watch", payload: { channelId }, remoteAddress });
it("confirms a recovered tune only on one matching player receipt, bound to address and channel",async()=>{
  const x=app.experience=new Experience();
  const stats=()=>x.report({services:[],conditions:[],skipped:[],events:[],recovery:"active"}).paths.find(p=>p.id==="iptv");
  hls.start.mockResolvedValueOnce("down");
  const watch=()=>app.inject({method:"POST",url:"/api/iptv/watch?measure=1",remoteAddress:TV_IP,payload:{channelId:"c1"}});
  const { traceId, recovery, kind }= (await watch()).json();
  expect(kind).toBe("TV");
  expect(recovery).toBe(true);
  const cancel=(remoteAddress:string)=>app.inject({method:"POST",url:"/api/iptv/playback",remoteAddress,
    payload:{event:"cancelled",channelId:"c1",source:"primary",traceId}});
  await cancel("10.20.0.6");
  expect(traceId).toBeTruthy();
  expect(stats()).toMatchObject({pending:1,confirmed:0,restored:1});
  const play=(remoteAddress=TV_IP,channelId="c1",id=traceId)=>app.inject({method:"POST",url:"/api/iptv/playback",remoteAddress,
    payload:{event:"started",channelId,source:"primary",traceId:id}});
  await play("10.20.0.6");
  await play(TV_IP,"c2");
  expect((await play(TV_IP,"c1","invalid")).statusCode).toBe(400);
  expect(stats()?.confirmed).toBe(0);
  expect((await play()).statusCode).toBe(204);
  await play();
  expect(stats()).toMatchObject({pending:0,confirmed:1,recovered:1});
  hls.start.mockResolvedValueOnce("no-interface");
  expect((await watch()).statusCode).toBe(503);
  expect(stats()).toMatchObject({failed:1,retried:1});
  const next=(await watch()).json();
  expect((await app.inject({method:"POST",url:"/api/iptv/playback",remoteAddress:TV_IP,
    payload:{event:"cancelled",channelId:"c1",source:"primary",traceId:next.traceId}})).statusCode).toBe(204);
  expect(stats()).toMatchObject({confirmed:1,pending:0,failed:1,unconfirmed:0});
});
it("attributes HLS trouble only via an enrolled TV token",async()=>{
  const x=app.experience=new Experience();
  const role={findUnique:vi.fn(async()=>({id:"tv",lastSeen:new Date(),room:{roomNumber:"201",isActive:true}}))};
  Object.assign(db,{roomTv:role});
  for(const headers of [{},{"x-room-tv":"a".repeat(64)}]){
    hls.start.mockResolvedValueOnce("no-interface");
    expect((await app.inject({method:"POST",url:"/api/iptv/watch?measure=1&room=999",payload:{channelId:"c1"},remoteAddress:TV_IP,headers})).statusCode).toBe(503);
  }
  x.report({services:[],conditions:[],skipped:[],events:[],recovery:"active"});
  expect(x.fleet([{number:"201",active:true},{number:"999",active:true}])?.events.map(e=>e.room)).toEqual(expect.arrayContaining(["201",null]));
  expect(role.findUnique).toHaveBeenCalledTimes(1);
});
const live = (url: string, remoteAddress: string) => app.inject({ url, remoteAddress });

it("lists hide source and non-playable channels; the guide is limited to them", async () => {
  const res = await app.inject({ url: "/api/iptv/hls/channels", remoteAddress: TV_IP });
  expect(res.statusCode).toBe(200);
  expect(res.headers["cache-control"]).toBe("no-store");
  expect(res.json()).toEqual([{ id: "c1", number: 1, name: "News", kind: "TV" }]);
  expect(res.body).not.toContain("239.");
  const guide = await app.inject({ url: "/api/iptv/hls/guide", remoteAddress: TV_IP });
  expect(guide.statusCode).toBe(200);
  expect(Object.keys(guide.json())).toEqual(["c1"]);
  expect(guide.json().c1[0].title).toBe("N");
});

it("guest Wi-Fi matrix: off, no session, TERMS, CODE", async () => {
  settings = { phoneLiveTv: false };
  await session("CODE");
  for (const res of [await watch(GUEST_IP), await app.inject({ url: "/api/iptv/hls/channels", remoteAddress: GUEST_IP })]) {
    expect(res.statusCode).toBe(403);
    expect(res.json().message).toBe(SIGN_IN);
  }
  settings = { phoneLiveTv: true };
  await store.endSession((await store.activeByMac(MAC))!.id, "EXPIRED", new Date());
  let res = await watch(GUEST_IP);
  expect(res.statusCode).toBe(403);
  expect(res.json().message).toBe(SIGN_IN);
  await session("TERMS");
  res = await app.inject({ url: "/api/iptv/hls/guide", remoteAddress: GUEST_IP });
  expect(res.statusCode).toBe(403);
  expect(res.json().message).toBe(GUESTS);
  await session("CODE");
  res = await watch(GUEST_IP);
  expect(res.statusCode).toBe(200);
  expect(res.json().url).toMatch(/^\/live\/[\w-]+\/index\.m3u8$/);
  expect((await app.inject({ url: "/api/iptv/hls/channels", remoteAddress: GUEST_IP })).statusCode).toBe(200);
});

it("a TV-network IP gets 200 and the playlist streams through", async () => {
  const res = await watch(TV_IP);
  expect(res.statusCode).toBe(200);
  expect(hls.start).toHaveBeenCalledWith({ id: "c1", kind: "TV" }, ["udp://239.1.1.1:1234"], expect.any(Function), expect.objectContaining({ maxChannels: 16 }), expect.any(Function), undefined);
  const file = await live(res.json().url, TV_IP);
  expect(file.statusCode).toBe(200);
  expect(file.headers["content-type"]).toBe("application/vnd.apple.mpegurl");
  expect(file.headers["cache-control"]).toBe("no-cache");
  expect(file.body).toBe("#EXTM3U\n");
  expect(hls.fetchFile).toHaveBeenCalledWith("c1", "index.m3u8");
  expect((await live(res.json().url, "10.20.0.6")).statusCode).toBe(403);
  expect((await live("/live/unknown/index.m3u8", TV_IP)).statusCode).toBe(403);
});

it("passes the service's 503 and Retry-After through; unreachable service is 503", async () => {
  const { url } = (await watch(TV_IP)).json();
  hls.fetchFile.mockResolvedValueOnce({ status: 503, headers: { "retry-after": "1" }, body: Readable.from([]) });
  let res = await live(url, TV_IP);
  expect(res.statusCode).toBe(503);
  expect(res.headers["retry-after"]).toBe("1");
  hls.fetchFile.mockRejectedValueOnce(new Error("ECONNREFUSED"));
  res = await live(url, TV_IP);
  expect(res.statusCode).toBe(503);
  expect(res.json().message).toBe("This channel isn't available right now.");
});

it("watch maps busy, down and no-interface to the exact 503 messages; 404 for unknown or not playable", async () => {
  hls.start.mockResolvedValueOnce("busy").mockResolvedValueOnce("busy"); // busy again after the retry
  let res = await watch(TV_IP);
  expect(res.statusCode).toBe(503);
  expect(res.json().message).toBe("This channel is busy right now. Try another channel.");
  for (const result of ["down", "no-interface"]) {
    hls.start.mockResolvedValueOnce(result);
    res = await watch(TV_IP);
    expect(res.statusCode).toBe(503);
    expect(res.json().message).toBe("This channel isn't available right now.");
  }
  expect((await watch(TV_IP, "c2")).statusCode).toBe(404);
  expect((await watch(TV_IP, "nope")).statusCode).toBe(404);
  db.iptvChannel.findUnique.mockResolvedValueOnce({ ...rows[0], isActive: false });
  expect((await watch(TV_IP)).statusCode).toBe(404);
  expect(hls.start).toHaveBeenCalledTimes(4);
});

it("a guest chooses the language, and only their own ticket changes", async () => {
  const tracks = [{ pid: 257, language: "eng", described: false }, { pid: 258, language: "fra", described: false }];
  plansOverride = (c) => ({ playsOn: "all", order: [c.source], aac: () => true, convert: () => false, tracks: () => tracks });
  try {
    const ask = (ip: string, sound?: string) => app.inject({ method: "POST", url: "/api/iptv/watch", remoteAddress: ip, payload: { channelId: "c1", sound } });
    const heard = async (ip: string, url: string) => { hls.fetchFile.mockClear(); await live(url.replace("index.m3u8", "seg1.ts"), ip); return hls.fetchFile.mock.calls[0]; };
    const first = (await ask(TV_IP)).json(), french = (await ask("10.20.0.6", "fra")).json(), missing = (await ask("10.20.0.7", "deu")).json();
    expect(first.sounds).toEqual([{ id: "eng", name: "English" }, { id: "fra", name: "Français" }]);
    expect([first.sound, french.sound, missing.sound]).toEqual(["eng", "fra", "eng"]);
    expect(JSON.stringify(first)).not.toContain("257");
    expect(await heard(TV_IP, first.url)).toEqual(["c1", "seg1.ts", undefined]);
    expect(await heard("10.20.0.6", french.url)).toEqual(["c1", "seg1.ts", "fra"]);
    expect(await heard("10.20.0.7", missing.url)).toEqual(["c1", "seg1.ts", undefined]);
    for (const bad of ["fr", "fra&x=1", "../etc", "fra-9"]) expect((await ask(TV_IP, bad)).statusCode).toBe(400);
  } finally { plansOverride = null; }
});

it("tells the guest which subtitles there are, and gives them with each piece of the picture", async () => {
  plansOverride = (c) => ({ playsOn: "all", order: [c.source], aac: () => true, convert: () => false, tracks: () => [{ pid: 300, language: "eng", kind: "dvb", page: 1, extra: 1, deaf: false }] });
  try {
    const got = (await watch(TV_IP)).json();
    expect(got.subtitles).toEqual([{ id: "eng", name: "English" }]);
    expect(got.sounds).toBeUndefined();
    hls.fetchFile.mockClear();
    expect((await live(got.url.replace("index.m3u8", "seg7.json"), TV_IP)).statusCode).toBe(200);
    expect(hls.fetchFile).toHaveBeenCalledWith("c1", "seg7.json", undefined);
    expect((await live(got.url.replace("index.m3u8", "seg7.json"), "10.20.0.99")).statusCode).toBe(403);
  } finally { plansOverride = null; }
  expect((await watch(TV_IP)).json().subtitles).toBeUndefined();
});

it("bad file names never reach the service", async () => {
  const { url } = (await watch(TV_IP)).json();
  const base = url.replace("index.m3u8", "");
  for (const file of ["..%2f..%2fetc%2fpasswd", "seg1.mp4", "..", "seg1234567890.ts", "index.m3u8x"]) {
    expect((await live(base + file, TV_IP)).statusCode).toBe(404);
  }
  expect((await live("/live/t/..%2f..%2fetc%2fpasswd", TV_IP)).statusCode).toBe(404);
  expect(hls.fetchFile).not.toHaveBeenCalled();
  expect((await live(base + "seg42.ts", TV_IP)).statusCode).toBe(200);
  expect(hls.fetchFile).toHaveBeenCalledWith("c1", "seg42.ts", undefined);
});

it("an ended session stops a phone ticket immediately", async () => {
  await session("CODE");
  const { url } = (await watch(GUEST_IP)).json();
  expect((await live(url, GUEST_IP)).statusCode).toBe(200);
  await store.endSession((await store.activeByMac(MAC))!.id, "EXPIRED", new Date());
  t += 1;
  expect((await live(url, GUEST_IP)).statusCode).toBe(403);
  await session("CODE");
  expect((await live(url, GUEST_IP)).statusCode).toBe(403); // dropped, not just refused
});

it("31 watch requests in a minute is 429", async () => {
  for (let i = 0; i < 30; i++) expect((await watch(TV_IP)).statusCode).toBe(200);
  expect((await watch(TV_IP)).statusCode).toBe(429);
  expect((await watch("10.20.0.6")).statusCode).toBe(200);
  t += 60_000;
  expect((await watch(TV_IP)).statusCode).toBe(200);
});

it("a client zapping through 5 channels leaves at most 2 started; a channel another IP still holds is not stopped", async () => {
  const zap = async (ip: string, ids: string[]) => {
    for (const id of ids) {
      db.iptvChannel.findUnique.mockImplementationOnce(async () => ({ ...rows[0], id }));
      expect((await watch(ip, id)).statusCode).toBe(200);
    }
  };
  await zap("10.20.0.9", ["z1"]);
  await zap(TV_IP, ["z1", "z2", "z3", "z4", "z5"]);
  const stopped = hls.stop.mock.calls.map(([id]) => id);
  expect(stopped.sort()).toEqual(["z2", "z3"]);
  const started = new Set(hls.start.mock.calls.map(([c]) => (c as { id: string }).id));
  expect([...started].filter((id) => !stopped.includes(id)).sort()).toEqual(["z1", "z4", "z5"]); // z1 is the other IP's
});

it("rezapping to the channel just evicted does not stop it", async () => {
  for (const id of ["c1", "z2", "c1"]) {
    if (id !== "c1") db.iptvChannel.findUnique.mockImplementationOnce(async () => ({ ...rows[0], id }));
    expect((await watch(TV_IP, id)).statusCode).toBe(200);
  }
  expect(hls.stop).not.toHaveBeenCalled();
});

it("the playlist re-checks the channel: deactivated or no longer playable is 404 and the ticket is dropped", async () => {
  for (const gone of [{ ...rows[0], isActive: false }, { ...rows[0], source: "udp://239.9.9.9:1234" }, null]) {
    hls.stop.mockClear();
    const { url } = (await watch(TV_IP)).json();
    expect((await live(url.replace("index.m3u8", "seg1.ts"), TV_IP)).statusCode).toBe(200);
    db.iptvChannel.findUnique.mockResolvedValueOnce(gone as never);
    expect((await live(url, TV_IP)).statusCode).toBe(404);
    expect(hls.stop).toHaveBeenCalledWith("c1");
    expect((await live(url, TV_IP)).statusCode).toBe(403);
  }
});

it("a phone re-check that throws refuses and drops the ticket", async () => {
  await session("CODE");
  const { url } = (await watch(GUEST_IP)).json();
  const real = store.activeByMac.bind(store);
  store.activeByMac = async () => { throw new Error("db down"); };
  t += 30_000;
  const res = await live(url, GUEST_IP);
  expect(res.statusCode).toBe(403);
  expect(res.json().message).toBe(SIGN_IN);
  store.activeByMac = real;
  expect((await live(url, GUEST_IP)).statusCode).toBe(403);
  expect(hls.stop).toHaveBeenCalledWith("c1");
});

it("a replacement Wi-Fi session on the same phone cannot inherit a ticket", async () => {
  await session("CODE");
  const { url } = (await watch(GUEST_IP)).json();
  t += 30_000;
  expect((await live(url, GUEST_IP)).statusCode).toBe(200); // checked, passed
  await session("CODE");
  expect((await live(url, GUEST_IP)).statusCode).toBe(403);
});

it("a playlist 404 (iptv-hls restarted or idle-stopped) restarts the channel and asks for a retry; a segment 404 does not", async () => {
  const { url } = (await watch(TV_IP)).json();
  hls.start.mockClear();
  const gone = () => hls.fetchFile.mockResolvedValueOnce({ status: 404, headers: {}, body: Readable.from([]) });
  gone();
  let res = await live(url, TV_IP);
  expect(res.statusCode).toBe(503);
  expect(res.headers["retry-after"]).toBe("1");
  expect(hls.start).toHaveBeenCalledWith({ id: "c1", kind: "TV" }, ["udp://239.1.1.1:1234"], expect.any(Function), expect.objectContaining({ maxChannels: 16 }), expect.any(Function), undefined);
  gone();
  hls.start.mockResolvedValueOnce("busy");
  res = await live(url, TV_IP);
  expect(res.statusCode).toBe(503);
  expect(res.json().message).toBe("This channel is busy right now. Try another channel.");
  gone();
  hls.start.mockResolvedValueOnce("down");
  res = await live(url, TV_IP);
  expect(res.statusCode).toBe(503);
  expect(res.json().message).toBe("This channel isn't available right now.");
  hls.start.mockClear();
  gone();
  res = await live(url.replace("index.m3u8", "seg7.ts"), TV_IP);
  expect(res.statusCode).toBe(404);
  expect(hls.start).not.toHaveBeenCalled();
});

it("a full appliance frees this IP's previous channel and retries; another IP's channel is kept", async () => {
  const watchAs = async (ip: string, id: string) => {
    db.iptvChannel.findUnique.mockImplementationOnce(async () => ({ ...rows[0], id }));
    return watch(ip, id);
  };
  expect((await watchAs("10.20.0.9", "o1")).statusCode).toBe(200);
  expect((await watchAs(TV_IP, "m1")).statusCode).toBe(200);
  hls.start.mockClear();
  hls.stop.mockClear();
  hls.start.mockResolvedValueOnce("busy").mockResolvedValueOnce("started");
  expect((await watchAs(TV_IP, "m2")).statusCode).toBe(200);
  expect(hls.start).toHaveBeenCalledTimes(2);
  expect(hls.stop.mock.calls.map(([id]) => id)).toEqual(["m1"]);
  // still busy after freeing: the guest gets the busy message
  hls.start.mockResolvedValueOnce("busy").mockResolvedValueOnce("busy");
  expect((await watchAs(TV_IP, "m3")).statusCode).toBe(503);
  expect(hls.stop.mock.calls.map(([id]) => id)).not.toContain("o1");
});

it("the retry waits until the freed channel has stopped", async () => {
  const watchAs = async (ip: string, id: string) => {
    db.iptvChannel.findUnique.mockImplementationOnce(async () => ({ ...rows[0], id }));
    return watch(ip, id);
  };
  expect((await watchAs(TV_IP, "m1")).statusCode).toBe(200);
  const order: string[] = [];
  hls.stop.mockImplementation(async () => { await new Promise((r) => setTimeout(r, 20)); order.push("stopped"); });
  hls.start.mockImplementationOnce(async () => "busy").mockImplementationOnce(async () => { order.push("retry"); return "started"; });
  expect((await watchAs(TV_IP, "m2")).statusCode).toBe(200);
  expect(order[0]).toBe("stopped");
  expect(order).toContain("retry");
  hls.stop.mockReset();
});

it("retries only failed streams with a recent active viewer", async () => {
  const { url } = (await watch(TV_IP)).json();
  expect(await routes.recover()).toBe(false);
  await live(url, TV_IP);
  hls.status.mockResolvedValueOnce({channels:[{id:"c1",state:"ready"}]});
  expect(await routes.recover()).toBe(false);
  expect(await routes.recover()).toBe(true);
  t += 30_000;
  expect(await routes.recover()).toBe(false);
  expect(hls.start).toHaveBeenCalledTimes(2);
  expect(hls.stop).not.toHaveBeenCalled();
});

it("viewers() on the registration counts recent /live fetches", async () => {
  const { url } = (await watch(TV_IP)).json();
  expect(routes.viewers()).toBe(0);
  await live(url, TV_IP);
  expect(routes.viewers()).toBe(1);
  t += 30_000;
  expect(routes.viewers()).toBe(0);
});

const converted = (playsOn: "all-converted" | "lg-only-mpeg2-off") => (c: { source: string }) => ({ playsOn, order: [c.source], aac: () => true, convert: () => true });

it("signals a playable alternative without exposing either headend address", async () => {
  plansOverride = c => ({ playsOn: "all", order: [c.source, "udp://239.2.2.2:1234"], aac: () => true, convert: () => false });
  const res = await watch(TV_IP);
  expect(res.json()).toEqual({ kind: "TV", url: expect.stringMatching(/^\/live\//), converted: false, hasFallback: true });
  expect(res.body).not.toContain("udp:");
});

it("watch answer keeps url and adds converted", async () => {
  plansOverride = converted("all-converted");
  const body = (await watch(TV_IP)).json();
  expect(body).toEqual({ kind: "TV", url: expect.stringMatching(/^\/live\/.+\/index\.m3u8$/), converted: true });
  expect((hls.start.mock.calls[0] as unknown[])[4]).toBeTypeOf("function");
  plansOverride = null;
  expect((await watch(TV_IP)).json().converted).toBe(false);
});

it("all-converted channels appear in the lineup and guide and can be watched", async () => {
  plansOverride = converted("all-converted");
  expect((await app.inject({ url: "/api/iptv/hls/channels", remoteAddress: TV_IP })).json()).toHaveLength(2);
  expect(Object.keys((await app.inject({ url: "/api/iptv/hls/guide", remoteAddress: TV_IP })).json())).toEqual(["c1", "c2"]);
  expect((await watch(TV_IP, "c2")).statusCode).toBe(200);
});

it("turning a channel's conversion off ends its playlist", async () => {
  plansOverride = converted("all-converted");
  const { url } = (await watch(TV_IP)).json();
  expect((await live(url, TV_IP)).statusCode).toBe(200);
  plansOverride = converted("lg-only-mpeg2-off");
  expect((await live(url, TV_IP)).statusCode).toBe(404);
});

it("the lineup query selects convert", async () => {
  await app.inject({ url: "/api/iptv/hls/channels", remoteAddress: TV_IP });
  expect(db.iptvChannel.findMany.mock.calls[0][0]).toMatchObject({ select: { convert: true } });
});

it("coalesces concurrent viewers on an existing channel and keeps feed names private",async()=>{
  const source=rows[0].source;
  const backupSource="udp://239.1.1.2:1234";
  const prior=health.view;
  Object.assign(rows[0],{backupSource});
  try {
    const {url}=(await watch(TV_IP)).json();
    health.view=c=>({...prior(c),qualitySwitch:"backup"});
    plansOverride=()=>({playsOn:"all",order:[backupSource,source],aac:()=>true,convert:()=>false});
    const responses=await Promise.all(Array.from({length:100},()=>live(url,TV_IP)));
    expect(responses.every(r=>r.statusCode===200 && !r.body.includes("239."))).toBe(true);
    expect(hls.prefer).toHaveBeenCalledTimes(1);
    expect(hls.prefer).toHaveBeenCalledWith("c1",source,backupSource);
    t+=11000;
    plansOverride=()=>({playsOn:"all",order:[source],aac:()=>true,convert:()=>false});
    await live(url,TV_IP);
    expect(hls.prefer).toHaveBeenCalledTimes(1);
  } finally {health.view=prior;rows[0].backupSource=null;}
});

it("shares only the outstanding playlist request across authorised rooms", async () => {
  const viewers = await Promise.all(Array.from({ length: 64 }, async (_, i) => {
    const ip = "10.20.1." + (i + 1);
    return { ip, url: (await watch(ip)).json().url };
  }));
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  hls.fetchFile.mockImplementationOnce(async () => {
    await wait;
    return { status: 200, headers: { "content-type": "application/vnd.apple.mpegurl" }, body: Readable.from(["#EXTM3U\nseg1.ts\n"]) };
  });
  db.iptvChannel.findUnique.mockClear();
  const pending = viewers.map(v => live(v.url, v.ip).then(res => res));
  try {
    expect((await live(viewers[0].url, viewers[1].ip)).statusCode).toBe(403);
    await new Promise(resolve => setImmediate(resolve));
    expect(hls.fetchFile).toHaveBeenCalledTimes(1);
    expect(db.iptvChannel.findUnique).toHaveBeenCalledTimes(1);
  } finally { release(); }
  for (const res of await Promise.all(pending)) expect(res.body).toBe("#EXTM3U\nseg1.ts\n");
  expect((await live(viewers[0].url, viewers[0].ip)).body).toBe("#EXTM3U\n");
  expect(hls.fetchFile).toHaveBeenCalledTimes(2);
});

it("withholds a ready playlist if the ticket expired while waiting for startup", async () => {
  const { url } = (await watch(TV_IP)).json();
  t += 6 * 3600_000 - 100;
  hls.fetchFile.mockImplementationOnce(async () => {
    t += 500;
    return { status: 200, headers: { "content-type": "application/vnd.apple.mpegurl" }, body: Readable.from(["#EXTM3U\nseg1.ts\n"]) };
  });
  const res = await live(url, TV_IP);
  expect(res.statusCode).toBe(403);
  expect(res.body).not.toContain("seg1.ts");
});

it("drops oversized playlist responses without poisoning the next request", async () => {
  const { url } = (await watch(TV_IP)).json();
  hls.fetchFile.mockResolvedValueOnce({ status: 200, headers: {}, body: Readable.from([Buffer.alloc(65536), "x"]) });
  expect((await live(url, TV_IP)).statusCode).toBe(503);
  expect((await live(url, TV_IP)).body).toBe("#EXTM3U\n");
});
