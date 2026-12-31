import { sharedJoin } from "./darwin.js";
import dgram from "node:dgram";
import os from "node:os";
import { Decoders, unknown, type Media } from "./media.js";
import { Transport } from "./transport.js";
import { FormatReader, tsRange, type Audio, type Subtitle, type Track, type Video } from "./ts.js";

export type JoinFn = (group: string, port: number, ifaceAddress: string, ms: number, onPacket: (b: Buffer, from?: string) => void) => Promise<void>;
type Interval = Pick<ReturnType<Transport["result"]>,"jitterMs"|"missing"|"lossPct">;
export type Result = { status: "healthy" | "unhealthy"; checkedAt: string; video: Video | null; audio: Audio | null; /** Only with more than one. */ tracks?: Track[]; subtitles?: Subtitle[]; /** Addresses that sent real TV packets. */ senders?: string[]; quality?: { halves?: Interval[] } & Media & ReturnType<Transport["result"]> };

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
    sock.on("error", (e: NodeJS.ErrnoException) => {
      if (!finished && !joined && process.platform==="darwin" && e.code==="EADDRINUSE") {
        finished=true;
        clearTimeout(timer);
        try { sock.close(); } catch { /* bind already failed */ }
        void sharedJoin(group,port,iface,ms,onPacket).then(resolve,reject);
      } else finish(e);
    });
    sock.on("message", (b, r) => onPacket(b, r.address));
    // Bound to the group, not 0.0.0.0, so parallel probes sharing a port don't see each other's streams.
    sock.bind({ port, address: group }, () => {
      try { sock.addMembership(group, iface); joined = true; } catch (e) { finish(e as Error); }
    });
  });

export class Prober {
  private revision=0;
  private buffers: Buffer[] = [];
  private priority = new Set<string>();
  private focusUntil = 0;
  private slowDecoderUntil = 0;
  private focused = new Set<string>();
  private longCapture = new Set<string>();
  private urgentOnly = false;
  private active = new Set<string>();
  private readonly decoders: Decoders;
  private readonly join: JoinFn;
  private readonly now: () => number;
  private readonly windowMs: number;
  private readonly intervalMs: number;
  private readonly concurrency: number;
  private interfaceName: string | null = null;
  private sources: string[] = [];
  private allowed = new Set<string>();
  private data = new Map<string, Result>();
  private lastRun: string | null = null;
  private running: Promise<void> | null = null;
  private rerun = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(opts: { join: JoinFn; decode?: (sample:Buffer)=>Promise<Media>; now?: () => number; windowMs?: number; intervalMs?: number; concurrency?: number }) {
    this.decoders=new Decoders(opts.decode);
    this.join = opts.join;
    this.now = opts.now ?? Date.now;
    this.windowMs = opts.windowMs ?? 6000;
    this.intervalMs = opts.intervalMs ?? 30_000;
    // Bounded captures. A long sweep skips timer ticks.
    this.concurrency = Math.max(1,Math.min(8,opts.concurrency ?? 8));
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
    else if (this.urgentOnly) this.rerun=true;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  setTargets(t: { interfaceName: string | null; sources: string[] }): void {
    if (this.interfaceName!==t.interfaceName) this.data.clear();
    this.focused.clear();
    this.longCapture.clear();
    this.priority.clear();
    this.revision++;
    this.interfaceName = t.interfaceName;
    this.allowed = new Set(t.sources);
    this.sources = [...this.allowed];
    // Release unused 8 MiB capture buffers on a smaller or empty lineup.
    this.buffers.length = Math.min(this.buffers.length, this.sources.length);
    for (const k of this.data.keys()) if (!this.allowed.has(k)) this.data.delete(k);
    void this.trigger();
  }

  // Revisit a suspect channel and its alternate without adding sockets,
  // interrupting the current capture or resetting the normal scan.
  recheck(sources: string[]) {
    const allowed = this.allowed;
    for (const source of sources) {
      if (allowed.has(source) && !this.active.has(source) && this.priority.size < 128) this.priority.add(source);
    }
    if (!this.running && this.priority.size) void this.trigger(true);
  }

  // Only accept configured inputs. Return a small snapshot for all viewers
  // of a channel, and queue at most one check per source.
  focus(sources:string[]) {
    const allowed = this.allowed;
    this.focusUntil = this.now()+5000;
    this.focused = new Set(sources.filter(s=>allowed.has(s)));
    if (!this.rerun) this.recheck([...this.focused]);
    const results: Record<string, Result> = {};
    for (const source of this.focused) {
      const reading=this.data.get(source);
      if (reading) results[source]=reading;
    }
    return results;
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

  private trigger(urgentOnly = false): Promise<void> {
    if (this.running) {
      this.rerun = true; // targets changed mid-run: go again once, never concurrently
      return this.running;
    }
    this.urgentOnly = urgentOnly;
    this.running = this.run(urgentOnly).finally(() => {
      this.running = null;
      if (this.rerun) { this.rerun = false; void this.trigger(); }
      else if (this.priority.size) void this.trigger(true);
    });
    return this.running;
  }

  private async run(urgentOnly: boolean): Promise<void> {
    const addr = ifaceAddress(this.interfaceName);
    if (!addr) this.priority.clear();
    if (addr) {
      const revision=this.revision;
      const queue = new Set(urgentOnly ? [] : this.sources);
      const worker = async () => {
        let preferUrgent = true;
        while (revision === this.revision && (queue.size || this.priority.size)) {
          const pool: Set<string> = this.priority.size && (preferUrgent || !queue.size) ? this.priority : queue;
          // Once a regular sweep drains, sustained priority work must
          // still yield to the next scheduled sweep.
          if (!queue.size) this.urgentOnly = true;
          const source = pool.values().next().value!;
          queue.delete(source);
          this.priority.delete(source);
          preferUrgent = pool !== this.priority;
          this.active.add(source);
          try { await this.check(source,addr,revision); }
          finally { this.active.delete(source); }
        }
      };
      await Promise.all(Array.from({ length: this.concurrency }, worker));
    }
    if (!urgentOnly) this.lastRun = new Date(this.now()).toISOString();
  }

  private async check(source: string, addr: string, revision:number): Promise<void> {
    const p = parseSource(source);
    let ok = false;
    const transport=new Transport(!!p?.rtp);
    const live = this.now()<this.focusUntil && this.focused.has(source) && !this.longCapture.has(source);
    // On slow CPUs a second decoder start can cost more than another
    // 1.5 s of capture. Collect enough media for two intervals in one pass.
    const quick = this.now()<this.slowDecoderUntil ? 5100 : 3600;
    const windowMs = live ? Math.min(quick,this.windowMs) : this.windowMs;
    const halves = live ? [new Transport(!!p?.rtp),new Transport(!!p?.rtp)] : null;
    const midpoint=performance.now()+windowMs/2;
    let warm: ReturnType<Decoders["warm"]>;
    let bytes=0;
    const limitBytes=8*1024*1024;
    let capture:Buffer|undefined;
    let open=true;
    const reader = new FormatReader(), senders = new Set<string>();
    if (p) {
      try {
        // The join should end itself after windowMs; give up 2 s later so one stuck socket can't stall the sweep.
        let limit: NodeJS.Timeout | undefined;
        const stuck = new Promise<void>((resolve) => { limit = setTimeout(resolve, windowMs + 2000); });
        await Promise.race([this.join(p.group, p.port, addr, windowMs, (b, from) => {
          if (!open) return;
          const range=tsRange(b,p.rtp);
          if (!range) return;
          ok=true;
          if (from && senders.size < 8) senders.add(from);
          const arrival=performance.now();
          transport.push(b,range,arrival);
          halves?.[arrival<midpoint ? 0 : 1].push(b,range,arrival);
          reader.push(b,p.rtp);
          if (live && !bytes) warm=this.decoders.warm();
          if (bytes+range[1]-range[0]<=limitBytes) {
            capture ??= this.buffers.pop() ?? Buffer.allocUnsafe(limitBytes);
            bytes+=b.copy(capture,bytes,range[0],range[1]);
          }
        }), stuck])
          .finally(() => clearTimeout(limit));
      } catch { /* join failed: unhealthy */ }
    }
    open=false;
    const checkedAt=new Date(this.now()).toISOString();
    const sample = this.revision===revision && capture && bytes>=188*16 ? capture.subarray(0,bytes) : undefined;
    const decodeStart=performance.now();
    const media = warm ? await warm(sample ?? Buffer.alloc(0))
      : sample ? await this.decoders.run(sample,live) : unknown;
    if (sample && performance.now()-decodeStart>2500) this.slowDecoderUntil=this.now()+60000;
    if (capture && this.buffers.length < this.sources.length) this.buffers.push(capture);
    const fmt = reader.get(), tracks = reader.tracks();
    if (this.revision===revision) {
      // A late keyframe can leave a short capture undecodable. Check a
      // full window before calling a declared video track missing.
      const needsVideo=(fmt?.video ?? this.data.get(source)?.video);
      const incomplete = live && needsVideo && needsVideo!=="none" &&
        (media.picture==="unchecked" || media.picture==="absent");
      if (incomplete) this.longCapture.add(source);
      else this.longCapture.delete(source);
      const quality={ ...transport.result(), ...media, ...(halves && {halves:halves.map(h=>h.result())}) };
      if (incomplete) quality.picture="unchecked";
      this.data.set(source, { status: ok ? "healthy" : "unhealthy", checkedAt, quality, ...(senders.size && { senders: [...senders].sort() }),
        video: fmt?.video ?? null, audio: fmt?.audio ?? null, ...(tracks.length > 1 && fmt?.video !== "none" && { tracks }), ...(reader.subtitles.length && { subtitles: reader.subtitles }) });
    }
  }
}
