import { spawn as cpSpawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statfsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import type { Readable } from "node:stream";
import type { Encoder } from "./encoder.js";
import { watchArrival } from "./arrival.js";
import { Rewind } from "./rewind.js";
import type { Recorder } from "./recorder.js";
import { Standby } from "./standby.js";
import { HW_FAULT, ffmpegArgs } from "./ffmpeg.js";
import { saveWords, Subtitles, type SubtitleTrack } from "./subtitle.js";

export type Proc = EventEmitter & { kill(signal?: NodeJS.Signals): boolean; stderr?: Readable | null; stdout?: Readable | null };
export type SpawnFn = (args: string[]) => Proc;
export type StartRequest = { sources: { url: string; from?: string[]; audioIsAac: boolean; sounds?: number[]; subtitles?: SubtitleTrack[]; video: "copy" | "convert" }[]; kind: "TV" | "RADIO"; interfaceName: string | null };
export type State = "starting" | "ready" | "failed" | "stopped";

const FILE = /^(index\.m3u8|seg\d{1,9}\.(ts|json))$/;
const POLL_MS = 250;
const MIB = 1024 * 1024;
const standbyBytes = (req: StartRequest) => (req.kind === "TV" ? 24 : 4) * MIB;
// A live input can keep FFmpeg running while no playable segments arrive.
// Allow four normal segment durations, including some keyframe jitter.
const STALL_MS = 16_000;
const KILL_GRACE_MS = 2000;
const LOG_LINES_PER_MIN = 20;
const CONVERT_FIRST_SEGMENT_MS = 12_000;
// A busy appliance may start several backups at once. Within the player's
// 32 s window allow 12 s for primary, 2 s to stop, 15 s for backup and 3 s to play.
const BACKUP_FIRST_SEGMENT_MS = 15_000;
const HW_FAULT_REASON = "The hardware encoder failed on a channel; using software until the service restarts.";

const realSpawn: SpawnFn = (args) => cpSpawn("ffmpeg", args, { stdio: ["ignore", args.at(-1) === "pipe:1" ? "pipe" : "ignore", "pipe"] });

type Channel = {
  id: string;
  req: StartRequest;
  addr: string;
  index: number;
  state: "starting" | "ready" | "failed";
  proc: Proc | null;
  poll?: NodeJS.Timeout;
  first?: NodeJS.Timeout;
  retiring?: Promise<void>;
  pair?: Standby;
  waiting?: { done: Promise<void>; finish: () => void };
  /** The last minutes, when the hotel lets guests pause live TV. */
  rewind?: Rewind;
  seen?: Buffer;
  change?: (target: number) => void;
  resume?: number;
  retryAfter?: number;
  idle?: NodeJS.Timeout;
  log: { since: number; lines: number };
};

export class Runner {
  private spawn: SpawnFn;
  private arrival?: typeof watchArrival;
  private root: string;
  private now: () => number;
  private max: number;
  private maxStandbys: number;
  private firstSegmentMs: number;
  private idleMs: number;
  private ifaceAddress: (name: string) => string | null;
  private testInput: boolean;
  private minFreeBytes: number;
  private freeBytes: () => number;
  private rewindBytes: () => number;
  private encoder: Encoder;
  private cores: number;
  private maxConversions: number | "auto" = "auto";
  private rewindSeconds = 0;
  private channels = new Map<string, Channel>();
  private stopping = new Map<string, Promise<void>>();
  private recorder?: Recorder;

  constructor(opts: { arrival?: typeof watchArrival; spawn?: SpawnFn; root: string; now?: () => number; maxChannels: number; firstSegmentMs?: number; idleMs?: number;
    ifaceAddress: (name: string) => string | null; testInput?: boolean; minFreeBytes?: number; freeBytes?: () => number; rewindBytes?: () => number;
    encoder?: Encoder; maxStandbys?: number; cores?: number; recorder?: Recorder }) {
    this.recorder = opts.recorder;
    this.spawn = opts.spawn ?? realSpawn;
    this.arrival = opts.arrival ?? (!opts.spawn && !opts.testInput && process.platform === "linux" ? watchArrival : undefined);
    this.root = opts.root;
    this.now = opts.now ?? Date.now;
    this.max = opts.maxChannels;
    this.maxStandbys = opts.maxStandbys ?? 4;
    this.firstSegmentMs = opts.firstSegmentMs ?? 10_000;
    this.idleMs = opts.idleMs ?? 60_000;
    this.ifaceAddress = opts.ifaceAddress;
    this.testInput = opts.testInput ?? false;
    this.minFreeBytes = opts.minFreeBytes ?? 64 * 1024 * 1024;
    this.encoder = opts.encoder ?? { encoder: "software" };
    this.cores = opts.cores ?? os.availableParallelism();
    this.freeBytes = opts.freeBytes ?? (() => { mkdirSync(this.root, { recursive: true }); const f = statfsSync(this.root); return f.bavail * f.bsize; });
    // Other services share this memory, and the unit's MemoryMax counts it.
    this.rewindBytes = opts.rewindBytes ?? (() => { const f = statfsSync(this.root); return Math.min(3072 * MIB, f.blocks * f.bsize * 0.4); });
  }

  start(id: string, req: StartRequest): "started" | "running" | "busy" | "no-interface" {
    // Do not share an output directory with a worker still shutting down.
    if (this.stopping.has(id)) return "busy";
    const existing = this.channels.get(id);
    if (existing && existing.state !== "failed") {
      this.touch(id);
      return "running";
    }
    const addr = this.testInput ? "127.0.0.1" : req.interfaceName ? this.ifaceAddress(req.interfaceName) : null;
    if (!addr) return "no-interface";
    // The segment root is a RAM-backed tmpfs: a new channel must not start where ffmpeg could not write.
    // Channels still starting haven't filled their segment window yet: hold ~32 MB each for them.
    const starting = [...this.channels.values()].filter((c) => c.state === "starting").length;
    const pairs = [...this.channels.values()].filter(c => c.pair);
    // Account for the private standby window including while it is still filling.
    const reserved = starting * 32 * MIB + pairs.reduce((total, c) => total + standbyBytes(c.req), 0);
    // Going back in time is a comfort. It never costs a guest a channel.
    this.shed(this.minFreeBytes + reserved + standbyBytes(req));
    const available = this.freeBytes() - reserved;
    if (this.running() >= this.max || (converts(req, 0) && this.converting() >= this.resolvedMaxConversions())
      || available < this.minFreeBytes) return "busy";
    if (existing) {
      this.clearTimers(existing);
      clearTimeout(existing.idle);
    }
    const ch: Channel = { id, req, addr, index: 0, state: "starting", proc: null, log: { since: this.now(), lines: 0 } };
    this.channels.set(id, ch);
    this.touch(id);
    // Extra copy workers are bounded separately from channels and never consume conversion slots.
    if (pairs.length < this.maxStandbys && available >= this.minFreeBytes + standbyBytes(req) &&
        req.sources.length === 2 && req.sources[0].url !== req.sources[1].url &&
        !converts(req, 0) && !converts(req, 1)) {
      this.launchPair(ch);
    } else this.launch(ch);
    return "started";
  }

  prefer(id: string, from: string, to: string): boolean {
    const ch = this.channels.get(id);
    if (!ch || ch.state !== "ready" || ch.retiring || ch.req.sources.length !== 2 ||
        ch.req.sources[ch.index]?.url !== from || from === to) return false;
    const target = 1 - ch.index;
    if (ch.req.sources[target]?.url !== to) return false;
    if (ch.pair) return ch.pair.prefer(target, this.now());
    if (!ch.change || !ch.proc || this.now() < (ch.retryAfter ?? 0)) return false;
    if (converts(ch.req, target) && !converts(ch.req, ch.index) && this.converting() >= this.resolvedMaxConversions()) return false;
    ch.retryAfter = this.now() + 60000;
    ch.change(target);
    return true;
  }

  touch(id: string): void {
    const ch = this.channels.get(id);
    if (!ch) return;
    clearTimeout(ch.idle);
    // A recorded channel goes on without viewers.
    ch.idle = setTimeout(() => { if (this.recorder?.wants(id)) this.touch(id); else void this.stop(id); }, this.idleMs);
  }

  /** The last viewer left. */
  async leave(id: string): Promise<void> {
    if (!this.recorder?.wants(id)) await this.stop(id);
  }

  state(id: string): State {
    return this.channels.get(id)?.state ?? "stopped";
  }

  // Once the first segment exists, hold one shared wait for the public
  // timeline. Avoid a retry round trip per viewer. Silent starts return
  // 503 immediately and the worker never publishes a partial segment.
  waitForPlaylist(id: string): Promise<void> | undefined {
    const ch = this.channels.get(id);
    if (ch?.state !== "starting" || !ch.pair?.warming) return;
    if (!ch.waiting) {
      let wake!: () => void;
      const done = new Promise<void>(resolve => { wake = resolve; });
      const finish = () => {
        clearTimeout(timer);
        ch.waiting = undefined;
        wake();
      };
      const timer = setTimeout(finish, 2400);
      ch.waiting = { done, finish };
    }
    return ch.waiting.done;
  }

  playlist(id: string) {
    const ch = this.channels.get(id);
    return ch?.state === "ready" ? ch.rewind?.playlist() ?? ch.pair?.playlist : undefined;
  }

  file(id: string, name: string): string | null {
    const ch = this.channels.get(id);
    if (!FILE.test(name) || !ch) return null;
    const p = path.join(this.dir(id), name);
    return existsSync(p) ? p : ch.rewind?.file(name) ?? null;
  }

  async stop(id: string): Promise<void> {
    const ch = this.channels.get(id);
    if (!ch) return this.stopping.get(id);
    this.channels.delete(id);
    this.clearTimers(ch);
    clearTimeout(ch.idle);
    const proc = ch.proc;
    ch.proc = null;
    const stopped = (ch.pair?.stop() ?? (proc ? kill(proc) : ch.retiring ?? Promise.resolve())).then(() => {
      rmSync(this.dir(id), { recursive: true, force: true });
    }).finally(() => this.stopping.delete(id));
    this.stopping.set(id, stopped);
    await stopped;
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.stopping.values(), ...[...this.channels.keys()].map((id) => this.stop(id))]);
  }

  setMax(n: number): void {
    this.max = n;
  }

  setMaxConversions(n: number | "auto"): void {
    this.maxConversions = n;
  }

  setRewind(minutes: number): void {
    this.rewindSeconds = minutes * 60;
  }

  /** Keeps the newest segments of a channel for guests who pause it. */
  private remember(ch: Channel, text: string): void {
    try { this.recorder?.take(ch.id, this.dir(ch.id), text); } catch (err) { this.logLine(ch, `recording: ${String(err)}`); }
    try {
      if (!this.rewindSeconds) {
        if (ch.rewind) while (ch.rewind.drop());
        ch.rewind = undefined;
        return;
      }
      (ch.rewind ??= new Rewind(this.dir(ch.id))).take(text, this.rewindSeconds);
    } catch (err) {
      ch.rewind = undefined; // live TV goes on without it
      this.logLine(ch, `rewind stopped: ${String(err)}`);
    }
    this.shed(this.minFreeBytes * 4);
  }

  /** Lets go of the oldest minutes, from the channel that keeps most, until `need` bytes are free. */
  private shed(need: number): void {
    const kept = [...this.channels.values()].flatMap((c) => (c.rewind ? [c.rewind] : []));
    if (!kept.length) return;
    const cap = this.rewindBytes();
    while (this.freeBytes() < need || kept.reduce((n, r) => n + r.held().bytes, 0) > cap) {
      const most = kept.reduce((a, b) => (b.held().bytes > a.held().bytes ? b : a));
      if (!most.held().bytes || !most.drop()) return;
    }
  }

  status(): { running: number; max: number; encoder: Encoder["encoder"]; encoderReason?: string; converting: number; maxConversions: number; autoMaxConversions: number;
    channels: { id: string; state: string; source: string; converted: boolean; failover?: true; protection?: ReturnType<Standby["protection"]>; rewindSeconds?: number }[] } {
    return {
      running: this.running(),
      max: this.max,
      encoder: this.encoder.encoder,
      ...(this.encoder.reason ? { encoderReason: this.encoder.reason } : {}),
      converting: this.converting(),
      maxConversions: this.resolvedMaxConversions(),
      autoMaxConversions: this.autoMaxConversions(),
      channels: [...this.channels.values()].map((c) => {
        const i = Math.min(c.index, c.req.sources.length - 1);
        return { id: c.id, state: c.state, source: c.req.sources[i].url, converted: converts(c.req, i),
          ...(c.pair ? { protection: c.pair.protection(this.now()) } : {}),
          ...(c.state !== "failed" && i > 0 ? { failover: true as const } : {}), ...(c.rewind ? { rewindSeconds: c.rewind.held().seconds } : {}) };
      }),
    };
  }

  private running(): number {
    return [...this.channels.values()].filter((c) => c.state !== "failed").length;
  }

  private converting(): number {
    return [...this.channels.values()].filter((c) => c.state !== "failed" && converts(c.req, c.index)).length;
  }

  private resolvedMaxConversions(): number {
    return this.maxConversions !== "auto" ? this.maxConversions : this.autoMaxConversions();
  }

  private autoMaxConversions(): number {
    return this.encoder.encoder === "hardware" ? 8 : Math.max(1, Math.floor(this.cores / 2));
  }

  private dir(id: string): string {
    return path.join(this.root, id);
  }

  private clearTimers(ch: Channel): void {
    ch.waiting?.finish();
    clearInterval(ch.poll);
    clearTimeout(ch.first);
  }

  private launchPair(ch: Channel): void {
    const dir = this.dir(ch.id);
    rmSync(dir, { recursive: true, force: true });
    ch.rewind = ch.seen = undefined;
    const pair = ch.pair = new Standby(dir, this.now(), this.spawn, (i, outDir) =>
      ffmpegArgs({ source: ch.req.sources[i].url, from: ch.req.sources[i].from, ifaceAddress: ch.addr, kind: ch.req.kind,
        audioIsAac: ch.req.sources[i].audioIsAac, sounds: ch.req.sources[i].sounds, subtitles: pidsOf(ch.req, i), testInput: this.testInput, standby: true, outDir }), kill, this.arrival?.(ch.req.sources[0].url, ch.addr),
      (i, proc) => listen(ch.req, i, proc));
    ch.poll = setInterval(() => {
      let result: ReturnType<Standby["sample"]>;
      try {
        result = pair.sample(this.now());
      } catch (err) {
        this.logLine(ch, `standby publication failed: ${String(err)}`);
        result = "failed";
      }
      if (result === "starting") return;
      if (result === "primary" || result === "backup") {
        ch.index = result === "backup" ? 1 : 0;
        ch.state = "ready";
        ch.waiting?.finish();
        // The snapshot is replaced only when a segment was added.
        if (pair.playlist && pair.playlist !== ch.seen) this.remember(ch, (ch.seen = pair.playlist).toString());
        return;
      }
      this.clearTimers(ch);
      ch.retiring = pair.stop();
      ch.pair = undefined;
      void ch.retiring.then(() => {
        ch.retiring = undefined;
        if (this.channels.get(ch.id) !== ch) return;
        // A dead or stale standby gets one fresh attempt via the conventional path.
        ch.index = result === "cold" ? 1 : ch.req.sources.length;
        this.launch(ch);
      });
    }, 125);
  }

  private launch(ch: Channel): void {
    const dir = this.dir(ch.id);
    if (ch.index >= ch.req.sources.length) {
      rmSync(dir, { recursive: true, force: true });
      ch.rewind = undefined;
      ch.state = "failed";
      return;
    }
    // Mid-stream (was ready): keep the old segments and playlist for players, continue numbering after them.
    const startNumber = ch.state === "ready" ? nextSegment(dir) : undefined;
    if (startNumber === undefined) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      ch.rewind = undefined;
      ch.state = "starting";
    }
    const playlist = path.join(dir, "index.m3u8");
    const src = ch.req.sources[ch.index];
    const convert = converts(ch.req, ch.index);
    // Only a hardware conversion uses VAAPI, so only its stderr can name a hardware fault.
    const hardware = convert && this.encoder.encoder === "hardware";
    let hwFault = false;
    // Once this process has written its first segment the hardware works; routine "[h264_vaapi @ ...]" warnings
    // and a later exit are a source problem, not a hardware fault.
    let produced = false;
    const proc = this.spawn(ffmpegArgs({ source: src.url, from: src.from, ifaceAddress: ch.addr, kind: ch.req.kind, audioIsAac: src.audioIsAac, sounds: src.sounds, subtitles: pidsOf(ch.req, ch.index), outDir: dir,
      testInput: this.testInput, startNumber, video: src.video, encoder: this.encoder.encoder }));
    ch.proc = proc;
    const subtitles = listen(ch.req, ch.index, proc);
    proc.once("exit", () => exited.add(proc));
    // Only the current process of a live channel may move it on; killed or replaced ones are ignored.
    const current = () => this.channels.get(ch.id) === ch && ch.proc === proc;
    const next = () => {
      this.clearTimers(ch);
      ch.proc = null;
      // Give the previous working source one attempt if a cold handoff fails.
      ch.index = ch.resume ?? ch.index + 1;
      ch.resume = undefined;
      this.launch(ch);
    };
    // A hardware fault line can trail "exit" (ffmpeg dies within a second of a VAAPI init failure), so a hardware
    // conversion decides once stderr has ended too. Others decide on exit, as before. Decide at most once.
    let hasExited = false;
    let stderrEnded = !hardware || !proc.stderr;
    let decided = false;
    const settle = () => {
      if (decided || !hasExited || !stderrEnded) return;
      decided = true;
      if (!current()) return;
      if (!hwFault || produced) return next();
      // The encoder, not the source, failed: the whole service drops to software and this source restarts at once.
      console.error(`[${ch.id}] hardware encoder fault; switching to software`);
      this.encoder = { encoder: "software", reason: HW_FAULT_REASON };
      this.clearTimers(ch);
      ch.proc = null;
      this.launch(ch);
    };
    proc.on("exit", () => { hasExited = true; settle(); });
    proc.on("error", (err) => { console.error(`[${ch.id}] ffmpeg: ${err.message}`); if (current()) next(); });
    if (proc.stderr) readline.createInterface({ input: proc.stderr }).on("line", (line) => {
      if (hardware && !produced && HW_FAULT.test(line)) hwFault = true;
      this.logLine(ch, line);
    }).on("close", () => { stderrEnded = true; settle(); });
    const advance = (target?: number) => {
      if (!current()) return;
      this.clearTimers(ch);
      ch.proc = null;
      ch.retiring = kill(proc);
      void ch.retiring.then(() => {
        ch.retiring = undefined;
        if (this.channels.get(ch.id) !== ch) return;
        if (target === undefined) return next();
        ch.resume = ch.index;
        ch.index = target;
        this.launch(ch);
      });
    };
    ch.change = advance;
    let last = (startNumber ?? 0) - 1;
    const inspect = () => {
      if (!current()) return;
      let text: string;
      try {
        text = readFileSync(playlist, "utf8");
      } catch {
        // The file may be between writes. The deadline still applies.
        return;
      }
      const numbers = [...text.matchAll(/^seg(\d{1,9})\.ts\r?$/gm)].map((m) => Number(m[1]));
      const newest = Math.max(last, ...numbers);
      if (newest <= last || !existsSync(path.join(dir, `seg${newest}.ts`))) return;
      if (subtitles) for (const n of numbers) if (n > last) saveWords(dir, n, subtitles.take(path.join(dir, `seg${n}.ts`)));
      last = newest;
      this.remember(ch, text);
      if (!produced) {
        ch.state = "ready";
        produced = true;
        ch.resume = undefined;
        clearInterval(ch.poll);
        ch.poll = setInterval(inspect, 1000);
      }
      clearTimeout(ch.first);
      ch.first = setTimeout(onDeadline, STALL_MS);
    };
    const onDeadline = () => {
      // A segment can land between the last poll and the timer, especially if
      // several timers are due on the same event-loop turn.
      const previous = last;
      inspect();
      if (last === previous) advance();
    };
    ch.poll = setInterval(inspect, POLL_MS);
    const primaryMs = convert ? CONVERT_FIRST_SEGMENT_MS : this.firstSegmentMs;
    ch.first = setTimeout(onDeadline, ch.index > 0 ? BACKUP_FIRST_SEGMENT_MS : primaryMs);
  }

  private logLine(ch: Channel, line: string): void {
    const t = this.now();
    if (t - ch.log.since >= 60_000) ch.log = { since: t, lines: 0 };
    if (ch.log.lines++ < LOG_LINES_PER_MIN) console.error(`[${ch.id}] ${line}`);
  }
}

const exited = new WeakSet<Proc>();

function converts(req: StartRequest, index: number): boolean {
  return req.kind === "TV" && req.sources[index]?.video === "convert";
}

const pidsOf = (req: StartRequest, index: number) => [...new Set(req.sources[index]?.subtitles?.map((t) => t.pid))];

/** Reads the subtitles FFmpeg hands over. Always, because FFmpeg would wait for a full pipe and the picture with it. */
function listen(req: StartRequest, index: number, proc: Proc): Subtitles | undefined {
  const tracks = req.sources[index]?.subtitles;
  if (!proc.stdout || !tracks?.length) return;
  const subtitles = new Subtitles(tracks);
  proc.stdout.on("data", (chunk: Buffer) => subtitles.push(chunk));
  return subtitles;
}

function nextSegment(dir: string): number {
  const ns = readdirSync(dir).map((f) => /^seg(\d{1,9})\.ts$/.exec(f)?.[1]).filter((n) => n !== undefined).map(Number);
  return ns.length ? Math.max(...ns) + 1 : 0;
}

// SIGTERM, then SIGKILL after 2 s; resolves once the process has exited.
function kill(proc: Proc): Promise<void> {
  return new Promise((resolve) => {
    if (exited.has(proc)) return resolve();
    const timer = setTimeout(() => proc.kill("SIGKILL"), KILL_GRACE_MS);
    proc.once("exit", () => { clearTimeout(timer); resolve(); });
    proc.kill("SIGTERM");
  });
}
