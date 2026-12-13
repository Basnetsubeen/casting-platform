import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Runner } from "../src/runner.js";

class FakeProc extends EventEmitter {
  signals: string[] = [];
  exited = false;
  constructor(public args: string[], public stubborn = false) { super(); }
  get outDir() { return path.dirname(this.args[this.args.length - 1]); }
  get startNumber() { const i = this.args.indexOf("-start_number"); return i < 0 ? 0 : Number(this.args[i + 1]); }
  produce(n = this.startNumber) {
    writeFileSync(path.join(this.outDir, `seg${n}.ts`), Buffer.from([0x47]));
    writeFileSync(path.join(this.outDir, "index.m3u8"), `#EXTM3U\nseg${n}.ts\n`);
  }
  exit(code: number | null = 0) { if (!this.exited) { this.exited = true; this.emit("exit", code, null); } }
  kill(sig: NodeJS.Signals = "SIGTERM") {
    this.signals.push(sig);
    if (!this.stubborn || sig === "SIGKILL") queueMicrotask(() => this.exit(null));
    return true;
  }
}

const tv = (...urls: string[]) => ({ kind: "TV" as const, interfaceName: "eth1", sources: urls.map((url) => ({ url, audioIsAac: true })) });
const A = "udp://239.1.1.1:1234";
const B = "udp://239.1.1.2:1234";

describe("Runner", () => {
  let procs: FakeProc[];
  let root: string;
  let stubborn: boolean;
  const make = (o: { maxChannels?: number; idleMs?: number; freeBytes?: () => number } = {}) => new Runner({
    root, freeBytes: o.freeBytes, maxChannels: o.maxChannels ?? 4, idleMs: o.idleMs, ifaceAddress: (n) => (n === "eth1" ? "10.0.0.2" : null),
    spawn: (args) => { const p = new FakeProc(args, stubborn); procs.push(p); return p; },
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
    procs = [];
    stubborn = false;
    root = mkdtempSync(path.join(os.tmpdir(), "iptv-hls-"));
  });
  afterEach(() => vi.useRealTimers());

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

  it("with no segment within 10 s the next source is spawned, then failed after the last", async () => {
    const r = make();
    r.start("c1", tv(A, B));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(procs[0].signals).toEqual(["SIGTERM"]);
    expect(procs).toHaveLength(2);
    expect(procs[1].args.join(" ")).toContain("239.1.1.2:1234");
    expect(r.state("c1")).toBe("starting");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(r.state("c1")).toBe("failed");
    expect(procs).toHaveLength(2);
    expect(r.status().running).toBe(0);
    // A later start begins again from the first source.
    expect(r.start("c1", tv(A, B))).toBe("started");
    expect(procs[2].args.join(" ")).toContain("239.1.1.1:1234");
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
    await vi.advanceTimersByTimeAsync(10_000);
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
    await vi.advanceTimersByTimeAsync(50_000);
    r.touch("c1");
    await vi.advanceTimersByTimeAsync(50_000);
    expect(r.state("c1")).toBe("ready");
    expect(procs[0].signals).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(procs[0].signals).toEqual(["SIGTERM"]);
    expect(r.state("c1")).toBe("stopped");
    await vi.advanceTimersByTimeAsync(0);
    expect(existsSync(path.join(root, "c1"))).toBe(false);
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
    expect(r.status()).toEqual({ running: 1, max: 0, channels: [{ id: "c1", state: "ready", source: A }] });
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
    expect(r.status()).toEqual({ running: 0, max: 4, channels: [] });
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
});
