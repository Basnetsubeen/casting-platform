import dgram from "node:dgram";
import os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { es, pat, pmt } from "./psi.js";
import { dgramJoin, Prober, parseSource, type JoinFn } from "../src/probe.js";

const ts = Buffer.alloc(188);
ts[0] = 0x47;
const iface = Object.keys(os.networkInterfaces()).find((k) => os.networkInterfaces()[k]?.some((a) => a.family === "IPv4"))!;

describe("parseSource", () => {
  it("accepts only multicast udp/rtp", () => {
    expect(parseSource("udp://239.1.1.5:1234")).toEqual({ group: "239.1.1.5", port: 1234, rtp: false });
    for (const s of ["udp://10.0.0.1:1234", "udp://240.0.0.1:1", "udp://239.1.1.5:0", "udp://239.1.1.5:70000", "http://239.1.1.5:1", "udp://239.1.1.5:1/x", "udp://@239.1.1.5:1", "udp://239.1.1.256:1"])
      expect(parseSource(s), s).toBeNull();
  });
});

describe("Prober", () => {
  it("probes up to 8 sources at once and marks healthy/unhealthy", async () => {
    let active = 0;
    let peak = 0;
    const join: JoinFn = async (group, _p, _a, _ms, onPacket) => {
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, 5));
      if (group === "239.1.1.1") onPacket(ts);
      active--;
    };
    const p = new Prober({ join, windowMs: 1 });
    const many = Array.from({ length: 20 }, (_, i) => `udp://239.1.1.${i + 1}:1234`);
    p.setTargets({ interfaceName: iface, sources: many });
    p.setTargets({ interfaceName: iface, sources: many }); // mid-run retarget
    await p.idle();
    expect(peak).toBe(8);
    const r = p.results();
    expect(Object.keys(r)).toHaveLength(20);
    expect(r["udp://239.1.1.1:1234"].status).toBe("healthy");
    expect(r["udp://239.1.1.2:1234"].status).toBe("unhealthy");
    expect(p.info().interfaceFound).toBe(true);
    p.setTargets({ interfaceName: iface, sources: ["udp://239.1.1.2:1234"] });
    expect(Object.keys(p.results())).toEqual(["udp://239.1.1.2:1234"]);
    await p.idle();
  });

  it("names who sent the stream, and ignores what isn't one", async () => {
    const p = new Prober({ join: async (_g, _p, _a, _ms, onPacket) => { onPacket(ts, "10.0.5.66"); onPacket(ts, "10.0.5.2"); onPacket(Buffer.from("noise"), "10.0.5.9"); }, windowMs: 1 });
    p.setTargets({ interfaceName: iface, sources: ["udp://239.1.1.1:1"] });
    await p.idle();
    expect(p.results()["udp://239.1.1.1:1"].senders).toEqual(["10.0.5.2", "10.0.5.66"]);
  });

  it("does not join without a usable interface", async () => {
    let joins = 0;
    const p = new Prober({ join: async () => void joins++ });
    for (const interfaceName of [null, "nope0"]) {
      p.setTargets({ interfaceName, sources: ["udp://239.1.1.1:1"] });
      await p.idle();
      expect(p.info().interfaceFound).toBe(false);
    }
    expect(joins).toBe(0);
  });

  it("a throwing join is unhealthy and the run continues", async () => {
    const join: JoinFn = async (group, _p, _a, _ms, onPacket) => {
      if (group === "239.1.1.1") throw new Error("boom");
      onPacket(ts);
    };
    const p = new Prober({ join });
    p.setTargets({ interfaceName: iface, sources: ["udp://239.1.1.1:1", "udp://239.1.1.2:1"] });
    await p.idle();
    expect(p.results()["udp://239.1.1.1:1"].status).toBe("unhealthy");
    expect(p.results()["udp://239.1.1.2:1"].status).toBe("healthy");
  });
});

describe("Prober formats", () => {
  it("reports the stream's formats, or null when no PMT was seen", async () => {
    const join: JoinFn = async (group, _p, _a, _ms, onPacket) => {
      onPacket(ts);
      if (group === "239.1.1.1") { onPacket(pat()); onPacket(pmt(es(0x1b, 0x101), es(0x0f, 0x102))); }
    };
    const p = new Prober({ join });
    p.setTargets({ interfaceName: iface, sources: ["udp://239.1.1.1:1", "udp://239.1.1.2:1"] });
    await p.idle();
    expect(p.results()["udp://239.1.1.1:1"]).toMatchObject({ status: "healthy", video: "h264", audio: "aac" });
    expect(p.results()["udp://239.1.1.2:1"]).toMatchObject({ status: "healthy", video: null, audio: null });
  });
});

describe("Prober pacing", () => {
  afterEach(() => vi.useRealTimers());

  it("a join that never settles is unhealthy after the window plus 2 s", async () => {
    vi.useFakeTimers();
    const p = new Prober({ join: () => new Promise(() => {}), windowMs: 3000 });
    p.setTargets({ interfaceName: iface, sources: ["udp://239.1.1.1:1234"] });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(p.results()).toEqual({});
    await vi.advanceTimersByTimeAsync(1);
    expect(p.results()["udp://239.1.1.1:1234"].status).toBe("unhealthy");
    await p.idle();
  });

  it("a timer tick during a sweep doesn't queue another sweep", async () => {
    vi.useFakeTimers();
    let joins = 0;
    const join: JoinFn = (_g, _p, _a, ms) => { joins++; return new Promise((r) => setTimeout(r, ms)); };
    const p = new Prober({ join, windowMs: 150, intervalMs: 100 });
    p.setTargets({ interfaceName: iface, sources: ["udp://239.1.1.1:1234"] });
    p.start();
    await vi.advanceTimersByTimeAsync(1_000);
    p.stop();
    // Sweeps start only on an idle tick (0, 200, 400, 600, 800), never back to back.
    expect(joins).toBeLessThanOrEqual(6);
    await vi.advanceTimersByTimeAsync(1_000);
    await p.idle();
  });
});

describe("dgramJoin", () => {
  // Parallel probes often share a port; a probe must count only packets sent to its own group.
  it("ignores packets on its port that aren't addressed to its group", async () => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const sender = dgram.createSocket("udp4");
    let seen = 0;
    const done = dgramJoin("239.255.77.1", port, "127.0.0.1", 300, () => void seen++).catch(() => undefined);
    const tick = setInterval(() => sender.send(ts, port, "127.0.0.1"), 20);
    await done;
    clearInterval(tick);
    sender.close();
    expect(seen).toBe(0);
  });

  it("still receives multicast sent to its group", async () => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const sender = dgram.createSocket("udp4");
    await new Promise<void>((r) => sender.bind(0, "127.0.0.1", r));
    sender.setMulticastInterface("127.0.0.1");
    sender.setMulticastLoopback(true);
    let seen = 0;
    const done = dgramJoin("239.255.77.2", port, "127.0.0.1", 300, () => void seen++);
    const tick = setInterval(() => sender.send(ts, port, "239.255.77.2"), 20);
    await done;
    clearInterval(tick);
    sender.close();
    expect(seen).toBeGreaterThan(0);
  });

  it("rejects, and closes its socket, when the interface address isn't on this machine", async () => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    await expect(dgramJoin("239.255.77.3", port, "203.0.113.9", 300, () => {})).rejects.toThrow();
    // The port is free again, so the socket was closed.
    const again = dgram.createSocket("udp4");
    await new Promise<void>((resolve, reject) => { again.once("error", reject); again.bind(port, "239.255.77.3", resolve); });
    again.close();
  });
});

it("rechecks only watched sources and prioritizes confirmation within the socket budget",async()=>{
  const sources=Array.from({length:8},(_,i)=>"udp://239.1.1."+(i+1)+":5000");
  const seen:string[]=[];
  let active=0;
  const probe=new Prober({concurrency:1,join:async group=>{
    seen.push(group);
    expect(++active).toBe(1);
    await new Promise(resolve=>setImmediate(resolve));
    active--;
  }});
  probe.setTargets({interfaceName:iface,sources});
  probe.recheck([sources[6],sources[6],"udp://239.1.1.88:5000"]);
  await probe.idle();
  expect(seen[1]).toBe("239.1.1.7");
  expect(new Set(seen).size).toBe(8);
  expect(seen).toHaveLength(8);
  probe.recheck([sources[0],sources[6]]);
  await probe.idle();
  expect(seen).toHaveLength(10);
});

it("returns only focused results, coalesces requests, and rejects unconfigured inputs",async()=>{
  const watched=["udp://239.1.1.1:5000","udp://239.1.1.2:5000"];
  const calls:number[]=[];
  const p=new Prober({join:async(_g,_p,_a,ms,emit)=>{calls.push(ms);emit(ts);}});
  p.setTargets({sources:watched,interfaceName:iface});
  await p.idle();
  for(let i=0;i<100;i++){
    const rows=p.focus([watched[0],"udp://239.1.1.99:5000"]);
    expect(Object.keys(rows)).toEqual([watched[0]]);
  }
  await p.idle();
  expect(calls).toEqual([6000,6000,3600]);
  expect(Object.keys(p.results())).toHaveLength(2);
});

it("still scans background channels while watched sources keep requeueing",async()=>{
  vi.useFakeTimers();
  const sources=[1,2,3].map(i=>"udp://239.1.1."+i+":5000");
  const seen:string[]=[];
  const p=new Prober({concurrency:1,intervalMs:100,windowMs:20,join:async group=>{
    seen.push(group);
    await new Promise(resolve=>setTimeout(resolve,20));
  }});
  try {
    p.start();
    await p.idle();
    p.setTargets({interfaceName:iface,sources});
    for(let i=0;i<35;i++){
      p.focus(sources.slice(0,2));
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(seen.filter(g=>g==="239.1.1.3").length).toBeGreaterThan(1);
  } finally {
    p.stop();
    await vi.advanceTimersByTimeAsync(500);
    await p.idle();
    vi.useRealTimers();
  }
});

it("releases pooled media buffers when the lineup shrinks or is removed",async()=>{
  const p=new Prober({join:async(_g,_p,_a,_ms,emit)=>{emit(ts);}});
  const sources=Array.from({length:8},(_,i)=>"udp://239.1.1."+(i+1)+":5000");
  const pool=()=> (p as unknown as {buffers:Buffer[]}).buffers.reduce((total,b)=>total+b.byteLength,0);
  p.setTargets({interfaceName:iface,sources});
  await p.idle();
  expect(pool()).toBe(8*8*1024*1024);
  p.setTargets({interfaceName:iface,sources:sources.slice(0,1)});
  await p.idle(); expect(pool()).toBe(8*1024*1024);
  p.setTargets({interfaceName:iface,sources:[]});
  await p.idle(); expect(pool()).toBe(0);
});
