import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Runner } from "../src/runner.js";

class FakeProc extends EventEmitter {
  signals: string[] = [];
  exited = false;
  stderr?: PassThrough;
  constructor(public args: string[], public stubborn = false) { super(); }
  get outDir() { return path.dirname(this.args[this.args.length - 1]); }
  get startNumber() { const i = this.args.indexOf("-start_number"); return i < 0 ? 0 : Number(this.args[i + 1]); }
  segment(n: number, duration = 2) {
    writeFileSync(path.join(this.outDir, `seg${n}.ts`), `${this.outDir}:${n}`);
    writeFileSync(path.join(this.outDir, "index.m3u8"), `#EXTM3U\n#EXTINF:${duration},\nseg${n}.ts\n`);
  }
  produce(n = this.startNumber) {
    writeFileSync(path.join(this.outDir, `seg${n}.ts`), Buffer.from([0x47]));
    writeFileSync(path.join(this.outDir, "index.m3u8"), `#EXTM3U\nseg${n}.ts\n`);
  }
  // Like a real child: stderr ends once the process is gone.
  exit(code: number | null = 0) { if (!this.exited) { this.exited = true; this.emit("exit", code, null); this.stderr?.end(); } }
  kill(sig: NodeJS.Signals = "SIGTERM") {
    this.signals.push(sig);
    if (!this.stubborn || sig === "SIGKILL") queueMicrotask(() => this.exit(null));
    return true;
  }
}

const tv = (...urls: string[]) => ({ kind: "TV" as const, interfaceName: "eth1", sources: urls.map((url) => ({ url, audioIsAac: true, video: "copy" as const })) });
const tvc = (...urls: string[]) => ({ ...tv(...urls), sources: urls.map((url) => ({ url, audioIsAac: false, video: "convert" as const })) });
const A = "udp://239.1.1.1:1234";
const B = "udp://239.1.1.2:1234";

describe("Runner", () => {
  let procs: FakeProc[];
  let root: string;
  let stubborn: boolean;
  let withStderr: boolean;
  const make = (o: { arrival?: ConstructorParameters<typeof Runner>[0]["arrival"]; maxStandbys?: number; maxChannels?: number; idleMs?: number; freeBytes?: () => number; rewindBytes?: () => number; encoder?: { encoder: "hardware" | "software"; reason?: string }; cores?: number } = {}) => new Runner({
    root, arrival: o.arrival, maxStandbys: o.maxStandbys ?? 0, freeBytes: o.freeBytes, rewindBytes: o.rewindBytes, maxChannels: o.maxChannels ?? 4, idleMs: o.idleMs, encoder: o.encoder, cores: o.cores, ifaceAddress: (n) => (n === "eth1" ? "10.0.0.2" : null),
    spawn: (args) => { const p = new FakeProc(args, stubborn); if (withStderr) p.stderr = new PassThrough(); procs.push(p); return p; },
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
    procs = [];
    stubborn = false;
    withStderr = false;
    root = mkdtempSync(path.join(os.tmpdir(), "iptv-hls-"));
  });
  afterEach(() => vi.useRealTimers());

  it("lets a paused guest go on where they stopped, and gives the memory back for a new channel", async () => {
    let free = 1e9;
    const runner = make({ freeBytes: () => free });
    runner.setRewind(15);
    runner.start("a", tv(A));
    const feed = procs[0];
    for (let n = 0; n < 5; n++) { feed.segment(n, 4); await vi.advanceTimersByTimeAsync(1000); rmSync(path.join(feed.outDir, `seg${n - 1}.ts`), { force: true }); }
    expect(runner.playlist("a")!.toString().match(/seg\d+\.ts/g)).toEqual(["seg0.ts", "seg1.ts", "seg2.ts", "seg3.ts", "seg4.ts"]);
    expect(readFileSync(runner.file("a", "seg0.ts")!, "utf8")).toContain(":0");
    expect(runner.status().channels[0].rewindSeconds).toBe(16);
    // Memory is short: what is kept goes first, and the live picture stays.
    free = 0;
    expect(runner.start("b", tv(B))).toBe("busy");
    expect(runner.playlist("a")!.toString().match(/seg\d+\.ts/g)).toEqual(["seg4.ts"]);
    free = 1e9;
    runner.setRewind(0);
    feed.segment(5, 4);
    await vi.advanceTimersByTimeAsync(1000);
    expect(runner.playlist("a")).toBeUndefined();
    expect(runner.file("a", "index.m3u8")).not.toBeNull();
    await runner.stopAll();
  });

  it("never keeps more than its share of memory, whatever is free", async () => {
    // A segment holds its folder's path, which is far shorter on Linux than on a Mac.
    const cap = () => 10 * `${procs[0].outDir}:10`.length;
    // Fix free space independently of the host. The low-space tests
    // exercise cache shedding, which otherwise overrides this byte cap.
    const runner = make({ rewindBytes: cap, freeBytes: () => 1024 ** 3 });
    runner.setRewind(30);
    runner.start("a", tv(A));
    const feed = procs[0];
    for (let n = 0; n < 40; n++) { feed.segment(n, 4); await vi.advanceTimersByTimeAsync(1000); rmSync(path.join(feed.outDir, `seg${n - 1}.ts`), { force: true }); }
    const kept = readdirSync(path.join(feed.outDir, "past")).map((f) => readFileSync(path.join(feed.outDir, "past", f)).length);
    expect(kept.length).toBeGreaterThan(1);
    expect(kept.length).toBeLessThan(15);
    expect(kept.reduce((a, b) => a + b, 0) - kept.at(-1)!).toBeLessThanOrEqual(cap());
    await runner.stopAll();
  });

  it.each(["TV", "RADIO"] as const)("starts %s from the second fresh segment on observed silence", async kind => {
    const close = vi.fn();
    const arrival = vi.fn(() => ({ silent: () => true, close }));
    const runner = make({ arrival, maxStandbys: 1 });
    runner.start("live", { ...tv(A, B), kind });
    expect(arrival).toHaveBeenCalledWith(A, "10.0.0.2");
    const [primary, backup] = procs;
    await vi.advanceTimersByTimeAsync(2000);
    backup.segment(0, 1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(runner.state("live")).toBe("starting");
    backup.segment(1, 1);
    await vi.advanceTimersByTimeAsync(125);
    expect(runner.state("live")).toBe("ready");
    expect(runner.status().channels[0].source).toBe(B);
    expect(primary.signals).toContain("SIGTERM");
    expect(close).toHaveBeenCalledOnce();
    await runner.stopAll();
    expect(close).toHaveBeenCalledOnce();
  });

  it("shares one bounded wait and unblocks all viewers on the second long GOP", async () => {
    const r = make({ maxStandbys: 1 });
    r.start("tv", tv(A, B));
    expect(r.waitForPlaylist("tv")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2500);
    procs[1].segment(0, 2);
    await vi.advanceTimersByTimeAsync(125);
    const done = r.waitForPlaylist("tv");
    expect(done).toBeInstanceOf(Promise);
    expect(r.waitForPlaylist("tv")).toBe(done);
    await vi.advanceTimersByTimeAsync(1875);
    expect(r.state("tv")).toBe("starting");
    procs[1].segment(1, 2);
    await vi.advanceTimersByTimeAsync(125);
    await done;
    expect(r.status().channels[0]).toMatchObject({ state: "ready", source: B });
    await r.stopAll();
  });

  it("releases the shared wait on timeout or stop without publishing a stalled backup", async () => {
    const r = make({ maxStandbys: 1 });
    r.start("tv", tv(A, B));
    procs[1].segment(0, 2);
    await vi.advanceTimersByTimeAsync(125);
    const done = r.waitForPlaylist("tv");
    await vi.advanceTimersByTimeAsync(2400);
    await done;
    const another = r.waitForPlaylist("tv");
    expect(another).not.toBe(done);
    expect(r.playlist("tv")).toBeUndefined();
    await r.stopAll();
    await another;
    expect(r.state("tv")).toBe("stopped");
  });

  it.each([1000, 2000])("shortens a stable %i ms feed stall only with advancing backup", async step => {
    const r = make({ maxStandbys: 1 });
    r.start("tv", tv(A, B));
    for (let i = 0; i < 4; i++) {
      for (const p of procs) p.segment(i, step / 1000);
      await vi.advanceTimersByTimeAsync(step);
    }
    procs[1].segment(4, step / 1000);
    await vi.advanceTimersByTimeAsync(600);
    expect(r.status().channels[0].source).toBe(A);
    await vi.advanceTimersByTimeAsync(250);
    expect(r.status().channels[0].source).toBe(B);
    await r.stopAll();
  });

  it("keeps primary startup grace on traffic and closes the observer on primary output", async () => {
    const close = vi.fn();
    const runner = make({ arrival: () => ({ silent: () => false, close }), maxStandbys: 1 });
    runner.start("live", tv(A, B));
    const [primary, backup] = procs;
    await vi.advanceTimersByTimeAsync(3000);
    backup.segment(0, 1);
    await vi.advanceTimersByTimeAsync(1000);
    backup.segment(1, 1);
    await vi.advanceTimersByTimeAsync(500);
    expect(runner.state("live")).toBe("starting");
    primary.segment(0, 1);
    await vi.advanceTimersByTimeAsync(1000);
    primary.segment(1, 1);
    await vi.advanceTimersByTimeAsync(125);
    expect(runner.status().channels[0].source).toBe(A);
    expect(close).toHaveBeenCalledOnce();
    await runner.stopAll();
  });

  it("does not use a stale alternate or leak an observer on a cancelled tune", async () => {
    const close = vi.fn();
    let silent = false;
    const runner = make({ arrival: () => ({ silent: () => silent, close }), maxStandbys: 1 });
    runner.start("live", tv(A, B));
    procs[1].segment(0, 1);
    await vi.advanceTimersByTimeAsync(750);
    procs[1].segment(1, 1);
    await vi.advanceTimersByTimeAsync(750);
    silent = true;
    await vi.advanceTimersByTimeAsync(125);
    expect(runner.state("live")).toBe("starting");
    await runner.stopAll();
    expect(close).toHaveBeenCalledOnce();
  });

  it("allows startup skew, then switches a stalled one-second feed in under two seconds",async()=>{
    const r=make({maxStandbys:1});
    r.start("tv",tv(A,B));
    const [a,b]=procs;
    for(let i=0;i<2;i++){ b.segment(i,1); await vi.advanceTimersByTimeAsync(900); }
    expect(r.status().channels[0].source).toBe(A);
    for(let i=0;i<3;i++){ a.segment(i,1); b.segment(i+2,1); await vi.advanceTimersByTimeAsync(1000); }
    expect(r.status().channels[0].source).toBe(A);
    b.segment(5,1);
    await vi.advanceTimersByTimeAsync(999);
    expect(r.status().channels[0].source).toBe(B);
    await r.stopAll();
  });

  it("splices a just-completed newer alternate on the next check",async()=>{
    const r=make({maxStandbys:1});
    r.start("tv",tv(A,B));
    const [a,b]=procs;
    for(let i=0;i<2;i++){ a.segment(i,1); b.segment(i,1); await vi.advanceTimersByTimeAsync(1000); }
    b.segment(2,1);
    await vi.advanceTimersByTimeAsync(125);
    expect(r.prefer("tv",A,B)).toBe(true);
    await vi.advanceTimersByTimeAsync(125);
    expect(r.status().channels[0].source).toBe(B);
    expect(readFileSync(r.file("tv","seg2.ts")!,"utf8")).toBe(b.outDir+":2");
    await r.stopAll();
  });

  it("joins on fresh media in both directions and refuses unknown sources or stale standbys", async()=>{
    const r=make({maxStandbys:1});
    r.start("tv",tv(A,B));
    const [a,b]=procs;
    for(let i=0;i<2;i++){ a.segment(100+i);b.segment(50+i);await vi.advanceTimersByTimeAsync(2000); }
    expect(r.prefer("tv",A,A)).toBe(false);
    expect(r.prefer("tv",A,"udp://239.1.1.8:1234")).toBe(false);
    expect(r.prefer("tv",B,A)).toBe(false);
    expect(r.prefer("tv",A,B)).toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(r.status().channels[0].source).toBe(A);
    a.segment(102);b.segment(52);
    await vi.advanceTimersByTimeAsync(500);
    expect(r.status().channels[0].source).toBe(B);
    expect(readFileSync(r.file("tv","seg2.ts")!,"utf8")).toContain(":52");
    expect(r.prefer("tv",B,A)).toBe(true);
    a.segment(103);b.segment(53);
    await vi.advanceTimersByTimeAsync(500);
    expect(r.status().channels[0].source).toBe(A);
    const list=readFileSync(r.file("tv","index.m3u8")!,"utf8");
    expect(list.match(/#EXT-X-DISCONTINUITY\n/g)).toHaveLength(2);
    expect(list.match(/seg\d+.ts/g)).toEqual(["seg0.ts","seg1.ts","seg2.ts","seg3.ts"]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(r.prefer("tv",A,B)).toBe(false);
    await r.stopAll();
  });

  it("waits for fresh primary media if the preferred alternate exits between segments",async()=>{
    const r=make({maxStandbys:1});
    r.start("tv",tv(A,B));
    const [a,b]=procs;
    for(let i=0;i<2;i++){ a.segment(i);b.segment(i);await vi.advanceTimersByTimeAsync(1000); }
    expect(r.prefer("tv",A,B)).toBe(true);
    b.segment(2);
    await vi.advanceTimersByTimeAsync(500);
    b.exit();
    await vi.advanceTimersByTimeAsync(500);
    expect(r.state("tv")).toBe("ready");
    a.segment(3);
    await vi.advanceTimersByTimeAsync(500);
    expect(r.status().channels[0].source).toBe(A);
    expect(readFileSync(r.file("tv","seg3.ts")!,"utf8")).toContain(":3");
    await r.stopAll();
  });

  it("retains numbering on a cold switch and resumes if the replacement cannot start",async()=>{
    const r=make();
    r.start("tv",tv(A,B));
    procs[0].produce(3);
    await vi.advanceTimersByTimeAsync(500);
    expect(r.prefer("tv",A,B)).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(procs[1].startNumber).toBe(4);
    procs[1].exit(1);
    expect(r.status().channels[0].source).toBe(A);
    expect(r.prefer("tv",A,B)).toBe(false);
    await r.stopAll();
  });

  it("publishes the advancing backup with one join, bounded old segments and no private paths", async () => {
    const r = make({ maxStandbys: 1 });
    r.start("tv", tv(A, B));
    const [primary, backup] = procs;
    const playlist = () => readFileSync(r.file("tv", "index.m3u8")!, "utf8");
    for (let n = 0; n < 3; n++) {
      primary.segment(100 + n);
      backup.segment(20 + n);
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(r.status().channels[0]).toMatchObject({ source: A, state: "ready" });
    backup.segment(23);
    await vi.advanceTimersByTimeAsync(1700);
    expect(r.status().channels[0]).toMatchObject({ source: B, failover: true });
    expect(playlist()).toContain("seg2.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:2,\nseg3.ts");
    expect(playlist()).not.toMatch(/udp:|239\.|\//);
    expect(readFileSync(r.file("tv", "seg3.ts")!, "utf8")).toBe(backup.outDir + ":23");
    expect(r.file("tv", "seg2.ts")).not.toBeNull();
    for (let n = 24; n <= 31; n++) {
      backup.segment(n);
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(playlist()).toContain("#EXT-X-MEDIA-SEQUENCE:6\n#EXT-X-DISCONTINUITY-SEQUENCE:1");
    expect(playlist()).not.toContain("#EXT-X-DISCONTINUITY\n");
    expect(r.file("tv", "seg3.ts")).toBeNull();
    expect(r.file("tv", "seg4.ts")).not.toBeNull();
    await r.stopAll();
  });

  it("does not promote a stale backup or switch on a slow primary keyframe", async () => {
    const r = make({ maxStandbys: 1 });
    r.start("tv", tv(A, B));
    procs[0].segment(0, 5);
    procs[1].segment(0);
    await vi.advanceTimersByTimeAsync(2000);
    procs[1].segment(1);
    await vi.advanceTimersByTimeAsync(3500);
    expect(r.status().channels[0].source).toBe(A);
    procs[0].segment(1, 5);
    await vi.advanceTimersByTimeAsync(11000);
    expect(r.status().channels[0].source).toBe(A);
    await vi.advanceTimersByTimeAsync(5500);
    expect(procs).toHaveLength(3);
    expect(procs[2].startNumber).toBe(2);
    await r.stopAll();
  });

  it("keeps warming radio after an immediate primary exit without spawning a third worker", async () => {
    const r = make({ maxStandbys: 1 });
    r.start("r", { ...tv(A, B), kind: "RADIO" });
    procs[0].exit();
    for (const n of [0, 1]) {
      procs[1].segment(n);
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(procs).toHaveLength(2);
    expect(r.status().channels[0]).toMatchObject({ source: B, failover: true, state: "ready" });
    await r.stopAll();
  });

  it("respects standby, conversion and memory limits and reaps both workers on stop", async () => {
    let free = 1000;
    const r = make({ maxStandbys: 1, freeBytes: () => free * 1024 * 1024 });
    r.start("one", tv(A, B));
    r.start("two", tv(A, B));
    expect(procs).toHaveLength(3);
    const stopped = r.stop("one");
    expect(r.start("one", tv(A, B))).toBe("busy");
    await stopped;
    expect(procs.slice(0, 2).every(p => p.exited)).toBe(true);
    expect(existsSync(path.join(root, "one"))).toBe(false);
    await r.stopAll();
    r.start("convert", tvc(A, B));
    expect(procs).toHaveLength(4);
    await r.stopAll();
    free = 80;
    r.start("lite", tv(A, B));
    expect(procs).toHaveLength(5);
    await r.stopAll();
  });

  it.each(["TV","RADIO"] as const)("rearms %s three times without overlapping workers or resetting sequence", async kind => {
    const r = make({ maxStandbys:1, idleMs:120000 });
    r.start("live", { ...tv(A,B), kind });
    const frame = async (...feeds: FakeProc[]) => {
      for (const f of feeds) f.segment(next.get(f) ?? 0, 1);
      for (const f of feeds) next.set(f, (next.get(f) ?? 0) + 1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(procs.filter(f => !f.exited).length).toBeLessThanOrEqual(2);
    };
    const next = new Map<FakeProc,number>();
    let [active, other] = procs;
    for (let i=0; i<3; i++) await frame(active,other);
    for (let count=1; count<=3; count++) {
      await frame(other);
      expect(r.status().channels[0]).toMatchObject({
        source:count%2 ? B : A, state:"ready", protection:{ switches:count, standby:"recovering" }
      });
      expect(active.exited).toBe(true);
      active = other;
      for (let i=0; i<4; i++) await frame(active);
      expect(procs).toHaveLength(count+2);
      other = procs.at(-1)!;
      expect(other).not.toBe(active);
      for (let i=0; i<3; i++) await frame(active,other);
      expect(r.status().channels[0].protection).toEqual({ standby:"ready", restarts:count, switches:count });
      const list = readFileSync(r.file("live","index.m3u8")!,"utf8");
      const seq = Array.from(list.matchAll(/^seg(\d+)\.ts$/gm), m=>Number(m[1]));
      expect(seq.at(-1)).toBe(2+count*8);
      expect(seq.every((n,i) => n === seq[0]+i)).toBe(true);
    }
    await r.stopAll();
    expect(procs.every(f=>f.exited)).toBe(true);
  });

  it("backs off a failed reserve launch without interrupting the active playlist", async () => {
    let attempts = 0;
    const r = new Runner({ root, maxChannels:1, maxStandbys:1, idleMs:120000,
      ifaceAddress:()=>"10.0.0.2", freeBytes:()=>1024**3,
      spawn:args=>{
        if (++attempts === 3) throw Error("worker temporarily unavailable");
        const proc = new FakeProc(args);
        procs.push(proc);
        return proc;
      } });
    r.start("live", tv(A,B));
    procs[1].exit(1);
    for (let n=0;n<40;n++) {
      procs[0].segment(n,1);
      await vi.advanceTimersByTimeAsync(1000);
      if (n > 0) expect(r.state("live")).toBe("ready");
    }
    expect(attempts).toBe(4);
    expect(procs.filter(p=>!p.exited)).toHaveLength(2);
    expect(r.status().channels[0]).toMatchObject({ source:A, protection:{ switches:0, restarts:1, standby:"warming" } });
    expect(r.file("live","seg39.ts")).toBeTruthy();
    await r.stopAll();
  });

  it("does not restart a silent standby in a loop and retries it once on real loss", async () => {
    const r = make({ maxStandbys: 1 });
    r.start("tv", tv(A, B));
    procs[1].exit();
    for (let n = 0; n < 10; n++) {
      procs[0].segment(n);
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(r.state("tv")).toBe("ready");
    expect(procs).toHaveLength(2);
    procs[0].exit();
    await vi.advanceTimersByTimeAsync(500);
    expect(procs[2].startNumber).toBe(10);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(r.state("tv")).toBe("failed");
    expect(procs).toHaveLength(3);
    await r.stopAll();
  });

  it("keeps the primary on a brief gap and does not mistake duplicate frames for a ready backup", async () => {
    const r = make({ maxStandbys: 1 });
    r.start("tv", tv(A, B));
    for (let n = 0; n < 3; n++) {
      procs[0].segment(n);
      procs[1].segment(0);
      await vi.advanceTimersByTimeAsync(2000);
    }
    procs[1].segment(1);
    await vi.advanceTimersByTimeAsync(1000);
    procs[0].segment(3);
    await vi.advanceTimersByTimeAsync(500);
    expect(r.status().channels[0]).toMatchObject({ source: A, state: "ready" });
    expect(procs[0].signals).toEqual([]);
    await r.stopAll();
  });

  it("the first segment makes the state ready", async () => {
    const r = make();
    expect(r.start("c1", tv(A))).toBe("started");
    expect(r.state("c1")).toBe("starting");
    expect(procs[0].args).toContain("udp://@239.1.1.1:1234?localaddr=10.0.0.2&fifo_size=50000&overrun_nonfatal=1&timeout=10000000");
    expect(procs[0].outDir).toBe(path.join(root, "c1"));
    procs[0].produce();
    await vi.advanceTimersByTimeAsync(300);
    expect(r.state("c1")).toBe("ready");
    expect(r.start("c1", tv(A))).toBe("running");
    expect(procs).toHaveLength(1);
  });

  it("a silent primary gets 10 s, then a silent backup is stopped after 15 s", async () => {
    const r = make();
    r.start("c1", tv(A, B));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(procs[0].signals).toEqual(["SIGTERM"]);
    expect(procs).toHaveLength(2);
    expect(procs[1].args.join(" ")).toContain("239.1.1.2:1234");
    expect(r.state("c1")).toBe("starting");
    await vi.advanceTimersByTimeAsync(14_999);
    expect(r.state("c1")).toBe("starting");
    await vi.advanceTimersByTimeAsync(1);
    expect(r.state("c1")).toBe("failed");
    expect(procs).toHaveLength(2);
    expect(r.status().running).toBe(0);
    // A later start begins again from the first source.
    expect(r.start("c1", tv(A, B))).toBe("started");
    expect(procs[2].args.join(" ")).toContain("239.1.1.1:1234");
  });

  it("accepts a late backup segment after a mid-stream switch and still detects a later stall", async () => {
    const r = make();
    r.start("c1", tv(A, B));
    procs[0].produce(3);
    await vi.advanceTimersByTimeAsync(300);
    procs[0].exit();
    await vi.advanceTimersByTimeAsync(13_000);
    expect(procs[1].signals).toEqual([]);
    procs[1].produce(4);
    await vi.advanceTimersByTimeAsync(3000);
    expect(r.status().channels[0]).toMatchObject({ source: B, state: "ready", failover: true });
    await vi.advanceTimersByTimeAsync(14_000);
    expect(r.state("c1")).toBe("failed");
  });

  it("checks the playlist at the stall deadline even between polls", async () => {
    const r = make();
    r.start("c1", tv(A, B));
    procs[0].produce(0);
    await vi.advanceTimersByTimeAsync(16_249);
    procs[0].produce(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(procs).toHaveLength(1);
    expect(procs[0].signals).toEqual([]);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(procs).toHaveLength(2);
  });

  it("a running channel whose ffmpeg exits is restarted on the next source", async () => {
    const r = make();
    r.start("c1", tv(A, B));
    procs[0].produce();
    await vi.advanceTimersByTimeAsync(300);
    expect(r.state("c1")).toBe("ready");
    procs[0].exit(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(procs).toHaveLength(2);
    expect(procs[1].args.join(" ")).toContain("239.1.1.2:1234");
    procs[1].exit(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.state("c1")).toBe("failed");
    expect(existsSync(path.join(root, "c1"))).toBe(false);
  });

  it("a mid-stream switch keeps the folder, continues numbering and stays ready", async () => {
    const r = make();
    r.start("c1", tv(A, B));
    procs[0].produce(0);
    procs[0].produce(1);
    procs[0].produce(2);
    await vi.advanceTimersByTimeAsync(300);
    expect(procs[0].args).not.toContain("-start_number");
    procs[0].exit(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.state("c1")).toBe("ready");
    expect(existsSync(path.join(root, "c1", "seg2.ts"))).toBe(true);
    expect(procs[1].startNumber).toBe(3);
    expect(procs[1].args.join(" ")).toContain("delete_segments+omit_endlist+discont_start");
    // The old playlist must not count as the new source's first segment.
    await vi.advanceTimersByTimeAsync(15_000);
    expect(procs[1].signals).toEqual(["SIGTERM"]);
    expect(r.state("c1")).toBe("failed");
  });

  it("a mid-stream switch is ready again once the new source writes its first segment", async () => {
    const r = make();
    r.start("c1", tv(A, B));
    procs[0].produce(0);
    await vi.advanceTimersByTimeAsync(300);
    procs[0].exit(1);
    await vi.advanceTimersByTimeAsync(0);
    procs[1].produce();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(procs[1].signals).toEqual([]);
    expect(r.state("c1")).toBe("ready");
  });

  it("restart after failed survives past the old idle deadline", async () => {
    const r = make({ idleMs: 1000 });
    r.start("c1", { ...tv(A), interfaceName: "eth1" });
    procs[0].exit(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.state("c1")).toBe("failed");
    await vi.advanceTimersByTimeAsync(500);
    expect(r.start("c1", tv(A))).toBe("started");
    procs[1].produce();
    for (let i = 0; i < 15; i++) { await vi.advanceTimersByTimeAsync(100); r.touch("c1"); }
    expect(r.state("c1")).toBe("ready");
  });

  it("60 s with no touch kills the process and removes the folder", async () => {
    const r = make();
    r.start("c1", tv(A));
    procs[0].produce();
    for (let n = 1; n <= 10; n++) {
      await vi.advanceTimersByTimeAsync(10_000);
      procs[0].produce(n);
      if (n === 5) r.touch("c1");
    }
    expect(r.state("c1")).toBe("ready");
    expect(procs[0].signals).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(procs[0].signals).toEqual(["SIGTERM"]);
    expect(r.state("c1")).toBe("stopped");
    await vi.advanceTimersByTimeAsync(0);
    expect(existsSync(path.join(root, "c1"))).toBe(false);
  });

  it("switches a frozen playlist once and continues the segment numbers", async () => {
    const r = make();
    r.start("c1", tv(A, B));
    procs[0].produce(5);
    await vi.advanceTimersByTimeAsync(10_000);
    procs[0].produce(5); // rewriting the same segment is not progress
    r.touch("c1");
    await vi.advanceTimersByTimeAsync(6_500);
    expect(procs[0].signals).toEqual(["SIGTERM"]);
    expect(procs).toHaveLength(2);
    expect(procs[1].startNumber).toBe(6);
    procs[1].produce(6);
    await vi.advanceTimersByTimeAsync(8_000);
    procs[1].produce(7);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(r.state("c1")).toBe("ready");
    expect(r.status().channels[0]).toMatchObject({ source: B, failover: true });
    await vi.advanceTimersByTimeAsync(7_000);
    expect(r.state("c1")).toBe("failed");
    expect(procs).toHaveLength(2);
  });

  it("stops during a stalled worker shutdown without launching a backup or deleting the next tune", async () => {
    stubborn = true;
    const r = make();
    r.start("c1", tv(A, B));
    procs[0].produce();
    await vi.advanceTimersByTimeAsync(16_500);
    const stopped = r.stop("c1");
    expect(r.start("c1", tv(B))).toBe("busy");
    await vi.advanceTimersByTimeAsync(2_000);
    await stopped;
    expect(procs).toHaveLength(1);
    expect(procs[0].signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(r.start("c1", tv(B))).toBe("started");
    procs[1].produce();
    await vi.advanceTimersByTimeAsync(500);
    expect(r.state("c1")).toBe("ready");
  });

  it("a process that ignores SIGTERM gets SIGKILL after 2 s", async () => {
    stubborn = true;
    const r = make();
    r.start("c1", tv(A));
    const done = r.stop("c1");
    await vi.advanceTimersByTimeAsync(1_999);
    expect(procs[0].signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(procs[0].signals).toEqual(["SIGTERM", "SIGKILL"]);
    await done;
    expect(existsSync(path.join(root, "c1"))).toBe(false);
  });

  it("cap reached answers busy without touching running channels", async () => {
    const r = make({ maxChannels: 1 });
    r.start("c1", tv(A));
    procs[0].produce();
    await vi.advanceTimersByTimeAsync(300);
    expect(r.start("c2", tv(B))).toBe("busy");
    expect(r.state("c1")).toBe("ready");
    expect(r.state("c2")).toBe("stopped");
    expect(procs).toHaveLength(1);
    r.setMax(0);
    expect(r.state("c1")).toBe("ready");
    expect(r.status()).toMatchObject({ running: 1, max: 0, channels: [{ id: "c1", state: "ready", source: A, converted: false }] });
  });

  it("no-interface when the interface is missing or has no IPv4 address", () => {
    const r = make();
    expect(r.start("c1", { ...tv(A), interfaceName: null })).toBe("no-interface");
    expect(r.start("c1", { ...tv(A), interfaceName: "nope0" })).toBe("no-interface");
    expect(procs).toHaveLength(0);
  });

  it("file() returns only playlist and segment paths that exist", async () => {
    const r = make();
    r.start("c1", tv(A));
    procs[0].produce();
    expect(r.file("c1", "index.m3u8")).toBe(path.join(root, "c1", "index.m3u8"));
    expect(r.file("c1", "seg0.ts")).toBe(path.join(root, "c1", "seg0.ts"));
    for (const name of ["seg1.ts", "../c1/index.m3u8", "seg0.ts.bak", "index.m3u8\0", "x.m3u8"]) expect(r.file("c1", name)).toBeNull();
    expect(r.file("c2", "index.m3u8")).toBeNull();
  });

  it("stopAll() kills everything", async () => {
    const r = make();
    r.start("c1", tv(A));
    r.start("c2", tv(B));
    await r.stopAll();
    expect(procs.map((p) => p.signals)).toEqual([["SIGTERM"], ["SIGTERM"]]);
    expect(r.status()).toMatchObject({ running: 0, max: 4, channels: [] });
    expect(existsSync(path.join(root, "c1"))).toBe(false);
  });

  it("answers busy without spawning when the segment disk is nearly full; started when there is room", () => {
    let free = 10 * 1024 * 1024;
    const r = make({ freeBytes: () => free });
    expect(r.start("c1", tv(A))).toBe("busy");
    expect(procs).toHaveLength(0);
    free = 100 * 1024 * 1024;
    expect(r.start("c1", tv(A))).toBe("started");
    expect(procs).toHaveLength(1);
  });

  it("reserves room for channels still starting, so several cold starts can't overrun the disk together", () => {
    const r = make({ freeBytes: () => 80 * 1024 * 1024 });
    expect(r.start("c1", tv(A))).toBe("started");
    expect(r.start("c2", tv(A))).toBe("busy"); // 80 MB minus one starting channel's ~32 MB is under the 64 MB floor
    expect(procs).toHaveLength(1);
  });

  it("a converting channel spawns conversion args and counts as converting", () => {
    const r = make();
    expect(r.start("c1", { ...tv(A), sources: [{ url: A, audioIsAac: false, video: "convert" as const }] })).toBe("started");
    expect(procs[0].args).toContain("libx264");
    expect(r.status().converting).toBe(1);
    expect(r.status().channels[0].converted).toBe(true);
  });

  it("the conversion cap answers busy for a new conversion", () => {
    const r = make();
    r.setMaxConversions(1);
    expect(r.start("c1", tvc(A))).toBe("started");
    expect(r.start("c2", tvc(B))).toBe("busy");
    expect(procs).toHaveLength(1);
  });

  it("copy channels are not limited by the conversion cap", () => {
    const r = make();
    r.setMaxConversions(0);
    expect(r.start("c1", tv(A))).toBe("started");
    expect(r.status().converting).toBe(0);
  });

  it("status reports what Automatic would resolve to, even with an explicit cap", () => {
    const hw = make({ encoder: { encoder: "hardware" }, cores: 4 });
    hw.setMaxConversions(2);
    expect(hw.status()).toMatchObject({ maxConversions: 2, autoMaxConversions: 8 });
    const sw = make({ cores: 6 });
    sw.setMaxConversions(1);
    expect(sw.status()).toMatchObject({ maxConversions: 1, autoMaxConversions: 3 });
  });
  it("auto resolves to 8 on hardware and floor(cores/2) (min 1) on software", () => {
    expect(make({ encoder: { encoder: "hardware" } }).status().maxConversions).toBe(8);
    expect(make({ cores: 4 }).status().maxConversions).toBe(2);
    expect(make({ cores: 1 }).status().maxConversions).toBe(1);
    const r = make({ cores: 4 });
    r.setMaxConversions(5);
    expect(r.status().maxConversions).toBe(5);
    r.setMaxConversions("auto");
    expect(r.status()).toMatchObject({ maxConversions: 2, encoder: "software", converting: 0 });
  });

  it("failover to a converting backup is not refused at the cap", async () => {
    const r = make();
    r.setMaxConversions(0);
    expect(r.start("c1", { ...tv(A), sources: [{ url: A, audioIsAac: true, video: "copy" as const }, { url: B, audioIsAac: false, video: "convert" as const }] })).toBe("started");
    procs[0].exit(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(procs).toHaveLength(2);
    expect(procs[1].args.join(" ")).toContain("239.1.1.2:1234");
    expect(procs[1].args).toContain("libx264");
    expect(r.status().converting).toBe(1);
  });

  it("a hardware fault restarts the same source in software and switches the service to software", async () => {
    withStderr = true;
    const r = make({ encoder: { encoder: "hardware" } });
    r.start("c1", tvc(A, B));
    expect(procs[0].args).toContain("h264_vaapi");
    const p = procs[0];
    p.stderr!.write("Failed to initialise VAAPI connection: -1 (unknown libva error).\n");
    await vi.advanceTimersByTimeAsync(0);
    p.exit(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(procs).toHaveLength(2);
    const next = procs[1];
    expect(next.args.join(" ")).toContain("239.1.1.1:1234");
    expect(next.args).toContain("libx264");
    expect(r.status()).toMatchObject({ encoder: "software", encoderReason: "The hardware encoder failed on a channel; using software until the service restarts." });
  });

  it("a non-hardware exit on hardware moves to the next source and keeps hardware", async () => {
    withStderr = true;
    const r = make({ encoder: { encoder: "hardware" } });
    r.start("c1", tvc(A, B));
    procs[0].stderr!.write("udp://239.1.1.1:1234: Connection timed out\n");
    await vi.advanceTimersByTimeAsync(0);
    procs[0].exit(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(procs).toHaveLength(2);
    expect(procs[1].args.join(" ")).toContain("239.1.1.2:1234");
    expect(procs[1].args).toContain("h264_vaapi");
    expect(r.status().encoder).toBe("hardware");
  });

  it("conversions get 12 s for the first segment, copy 10 s", async () => {
    const r = make();
    r.start("c1", tvc(A, B));
    await vi.advanceTimersByTimeAsync(11_000);
    expect(procs).toHaveLength(1);
    expect(procs[0].signals).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(procs[0].signals).toEqual(["SIGTERM"]);
    expect(procs).toHaveLength(2);
  });

  it("a hardware fault line that arrives after exit still restarts the same source in software", async () => {
    withStderr = true;
    const r = make({ encoder: { encoder: "hardware" } });
    r.start("c1", tvc(A, B));
    const p = procs[0];
    p.exited = true;
    p.emit("exit", 1, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(procs).toHaveLength(1); // waits for stderr to end before deciding
    p.stderr!.end("Failed to initialise VAAPI connection: -1 (unknown libva error).\n");
    await vi.advanceTimersByTimeAsync(0);
    expect(procs).toHaveLength(2);
    expect(procs[1].args.join(" ")).toContain("239.1.1.1:1234");
    expect(procs[1].args).toContain("libx264");
    expect(r.status()).toMatchObject({ encoder: "software", encoderReason: "The hardware encoder failed on a channel; using software until the service restarts." });
    await vi.advanceTimersByTimeAsync(0);
    expect(procs).toHaveLength(2); // exit and close don't advance twice
  });

  it("a vaapi line after the first segment is not a hardware fault: the next source, hardware kept", async () => {
    withStderr = true;
    const r = make({ encoder: { encoder: "hardware" } });
    r.start("c1", tvc(A, B));
    procs[0].produce();
    await vi.advanceTimersByTimeAsync(300);
    expect(r.state("c1")).toBe("ready");
    procs[0].stderr!.write("[h264_vaapi @ 0x1] Driver does not support some wanted packed headers.\n");
    await vi.advanceTimersByTimeAsync(0);
    procs[0].exit(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(procs).toHaveLength(2);
    expect(procs[1].args.join(" ")).toContain("239.1.1.2:1234");
    expect(procs[1].args).toContain("h264_vaapi");
    expect(r.status().encoder).toBe("hardware");
  });

  it("a vaapi warning before the first segment does not count once the process becomes ready", async () => {
    withStderr = true;
    const r = make({ encoder: { encoder: "hardware" } });
    r.start("c1", tvc(A, B));
    procs[0].stderr!.write("[h264_vaapi @ 0x1] Driver does not support some wanted packed headers.\n");
    await vi.advanceTimersByTimeAsync(0);
    procs[0].produce();
    await vi.advanceTimersByTimeAsync(300);
    procs[0].exit(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(procs[1].args.join(" ")).toContain("239.1.1.2:1234");
    expect(r.status().encoder).toBe("hardware");
  });
});
