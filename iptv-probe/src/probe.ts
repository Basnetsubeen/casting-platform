import dgram from "node:dgram";
import os from "node:os";
import { FormatReader, hasTsPacket, type Audio, type Video } from "./ts.js";

export type JoinFn = (group: string, port: number, ifaceAddress: string, ms: number, onPacket: (b: Buffer) => void) => Promise<void>;
export type Result = { status: "healthy" | "unhealthy"; checkedAt: string; video: Video | null; audio: Audio | null };

const SOURCE = /^(udp|rtp):\/\/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/;

// Strict: multicast IPv4 group (224-239.x.x.x) and port 1-65535, nothing else.
export function parseSource(s: string): { group: string; port: number; rtp: boolean } | null {
  const m = SOURCE.exec(s);
  if (!m) return null;
  const o = m.slice(2, 6).map(Number);
  const port = Number(m[6]);
  if (o.some((n) => n > 255) || o[0] < 224 || o[0] > 239 || port < 1 || port > 65535) return null;
  return { group: o.join("."), port, rtp: m[1] === "rtp" };
}

function ifaceAddress(name: string | null): string | null {
  if (!name) return null;
  return os.networkInterfaces()[name]?.find((a) => a.family === "IPv4")?.address ?? null;
}

export const dgramJoin: JoinFn = (group, port, iface, ms, onPacket) =>
  new Promise((resolve, reject) => {
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    let joined = false;
    let finished = false;
    const finish = (err?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (joined) try { sock.dropMembership(group, iface); } catch { /* closing anyway */ }
      try { sock.close(); } catch { /* already closed */ }
      err ? reject(err) : resolve();
    };
    const timer = setTimeout(() => finish(), ms);
    sock.on("error", finish);
    sock.on("message", onPacket);
    // Bound to the group, not 0.0.0.0, so parallel probes sharing a port don't see each other's streams.
    sock.bind({ port, address: group }, () => {
      try { sock.addMembership(group, iface); joined = true; } catch (e) { finish(e as Error); }
    });
  });

export class Prober {
  private readonly join: JoinFn;
  private readonly now: () => number;
  private readonly windowMs: number;
  private readonly intervalMs: number;
  private readonly concurrency: number;
  private interfaceName: string | null = null;
  private sources: string[] = [];
  private data = new Map<string, Result>();
  private lastRun: string | null = null;
  private running: Promise<void> | null = null;
  private rerun = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(opts: { join: JoinFn; now?: () => number; windowMs?: number; intervalMs?: number; concurrency?: number }) {
    this.join = opts.join;
    this.now = opts.now ?? Date.now;
    this.windowMs = opts.windowMs ?? 3000;
    this.intervalMs = opts.intervalMs ?? 5 * 60_000;
    // 8 at a time: 300 sources x 3 s finish in about 2 minutes, well inside the 15-minute stale window.
    this.concurrency = opts.concurrency ?? 8;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.intervalMs);
    this.timer.unref();
    this.tick();
  }

  // The timer only starts an idle sweep; queueing one behind a long sweep would run them back to back.
  private tick(): void {
    if (!this.running) void this.trigger();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  setTargets(t: { interfaceName: string | null; sources: string[] }): void {
    this.interfaceName = t.interfaceName;
    this.sources = [...new Set(t.sources)];
    const keep = new Set(this.sources);
    for (const k of [...this.data.keys()]) if (!keep.has(k)) this.data.delete(k);
    void this.trigger();
  }

  results(): Record<string, Result> {
    return Object.fromEntries(this.data);
  }

  info() {
    return { interfaceName: this.interfaceName, interfaceFound: ifaceAddress(this.interfaceName) !== null, lastRunAt: this.lastRun, targetCount: this.sources.length };
  }

  // Resolves when no run is in progress (used by tests and shutdown).
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  private trigger(): Promise<void> {
    if (this.running) {
      this.rerun = true; // targets changed mid-run: go again once, never concurrently
      return this.running;
    }
    this.running = this.run().finally(() => {
      this.running = null;
      if (this.rerun) { this.rerun = false; void this.trigger(); }
    });
    return this.running;
  }

  private async run(): Promise<void> {
    const addr = ifaceAddress(this.interfaceName);
    if (addr) {
      const queue = [...this.sources];
      const worker = async () => {
        for (let source = queue.shift(); source !== undefined; source = queue.shift()) await this.check(source, addr);
      };
      await Promise.all(Array.from({ length: Math.min(this.concurrency, queue.length) }, worker));
    }
    this.lastRun = new Date(this.now()).toISOString();
  }

  private async check(source: string, addr: string): Promise<void> {
    const p = parseSource(source);
    let ok = false;
    const reader = new FormatReader();
    if (p) {
      try {
        // The join should end itself after windowMs; give up 2 s later so one stuck socket can't stall the sweep.
        let limit: NodeJS.Timeout | undefined;
        const stuck = new Promise<void>((resolve) => { limit = setTimeout(resolve, this.windowMs + 2000); });
        await Promise.race([this.join(p.group, p.port, addr, this.windowMs, (b) => { if (hasTsPacket(b, p.rtp)) { ok = true; reader.push(b, p.rtp); } }), stuck])
          .finally(() => clearTimeout(limit));
      } catch { /* join failed: unhealthy */ }
    }
    const fmt = reader.get();
    if (this.sources.includes(source)) {
      this.data.set(source, { status: ok ? "healthy" : "unhealthy", checkedAt: new Date(this.now()).toISOString(), video: fmt?.video ?? null, audio: fmt?.audio ?? null });
    }
  }
}
