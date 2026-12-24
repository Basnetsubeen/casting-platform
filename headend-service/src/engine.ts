import type { ChildProcess } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { EMPTY, engineArgs, outputFile, type Config, type Input, type Service } from "./config.js";
import { readGuide, readPids, Tables, tags, type Pid, type Programme } from "./tables.js";

export type InputState = "off" | "starting" | "ok" | "no-signal" | "no-data" | "no-tuner" | "no-port" | "failed" | "no-engine";
export type Check = { id: "lock" | "pat" | "continuity" | "pmt" | "pid" | "transport"; ok: boolean; count?: number };
export type Point = { t: number; strength: number | null; quality: number | null; errors: number; mbps: number; ok: boolean };
export type Deps = {
  dir: string;
  spawn: (args: string[]) => ChildProcess;
  /** Asks a running engine something. Null when it has no answer. */
  ask: (socket: string, ...command: string[]) => Promise<string | null>;
  address: (name: string | null) => string | null;
  hasTuner: (adapter: number, frontend: number) => boolean;
  now?: () => number;
  /** Lets the unprivileged engine read what we write. */
  share?: (file: string) => Promise<void>;
};

const START_MS = 15_000;
const RETRY = [2_000, 5_000, 15_000, 30_000, 60_000];
const HISTORY = 24 * 60;
/** A backup takes over after this long without a picture, and the first source returns after a full minute of good signal. */
export const TAKE_OVER_MS = 1_500, RETURN_MS = 60_000, MAX_SWITCHES = 6;

class Line {
  tables = new Tables();
  child: ChildProcess | null = null;
  pids = new Map<number, Pid>();
  locked = false; bitrate = 0; strength: number | null = null; quality: number | null = null; ber: number | null = null;
  cam: { ready: boolean; name: string | null } | null = null;
  started = 0; failures = 0; retryAt = 0; fault: InputState | null = null; since: number;
  history: Point[] = [];
  private buffer = "";
  /** Counters at each poll of the last minute, for errors a minute. */
  private marks: { t: number; continuity: number; transport: number }[] = [];
  written: string | null = null;
  constructor(readonly input: Input, readonly key: string, now: number) { this.since = now; }

  read(chunk: string) {
    this.buffer = (this.buffer + chunk).slice(-1_000_000);
    let end;
    while ((end = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
      if (/^<(PAT|PMT|SDT|NIT)[ >]/.test(line)) { this.tables.table(line); continue; }
      const t = tags(line).next().value;
      if (!t) continue;
      if (t.name === "EVENT" && t.attrs.cause === "nolock") this.locked = false;
      if (t.name !== "STATUS") continue;
      const a = t.attrs;
      if (a.type === "lock") this.locked = a.status === "1";
      else if (a.type === "bitrate") this.bitrate = a.status === "1" ? +a.value : 0;
      else if (a.type === "frontend") { this.strength = +a.strength / 655.35; this.quality = +a.snr / 655.35; this.ber = +a.ber; }
      else if (a.type === "cam") this.cam = a.status === "1" ? { ready: true, name: a.cam_name || null } : { ready: false, name: null };
    }
  }

  poll(xml: string, now: number) {
    this.pids = readPids(xml);
    const total = (k: "continuity" | "transport") => [...this.pids.values()].reduce((n, p) => n + p[k], 0);
    this.marks = [...this.marks.filter((m) => now - m.t <= 60_000), { t: now, continuity: total("continuity"), transport: total("transport") }];
  }
  errors(k: "continuity" | "transport") {
    const first = this.marks[0], last = this.marks.at(-1);
    return first && last ? Math.max(0, last[k] - first[k]) : 0;
  }
  stopped() { this.child = null; this.locked = false; this.bitrate = 0; this.pids = new Map(); this.marks = []; this.cam = null; this.strength = this.quality = this.ber = null; }

  state(now: number): InputState {
    if (!this.input.enabled) return "off";
    if (this.fault) return this.fault;
    if (this.child && this.locked) return this.bitrate > 0 ? "ok" : now - this.started < START_MS ? "starting" : "no-data";
    return this.child ? (now - this.started < START_MS ? "starting" : "no-signal") : "failed";
  }

  /** The first-priority stream checks of ETSI TR 101 290, over the last minute. */
  checks(watched: Set<number>): Check[] {
    const seen = (pid: number, ms: number) => { const p = this.pids.get(pid); return !!p && p.seenMs <= ms; };
    const services = this.tables.view().services;
    const continuity = this.errors("continuity"), transport = this.errors("transport");
    return [
      { id: "lock", ok: this.locked && this.bitrate > 0 },
      { id: "pat", ok: seen(0, 500) },
      { id: "continuity", ok: continuity === 0, count: continuity },
      { id: "pmt", ok: services.length > 0 && services.every((s) => seen(s.pmtPid, 1000)) },
      { id: "pid", ok: services.filter((s) => watched.has(s.sid)).every((s) => s.pids.length > 0 && s.pids.slice(0, 1).every((p) => seen(p, 5000))) },
      { id: "transport", ok: transport === 0, count: transport },
    ];
  }

  /** What one service is doing here: its data rate, and whether a TV could show it. */
  service(sid: number, now: number) {
    const s = this.tables.view().services.find((x) => x.sid === sid);
    // Until packets have been counted, nothing is known to be playing.
    if (this.state(now) !== "ok" || !this.pids.size) return { state: "no-signal" as const, bitrate: 0, errors: 0 };
    if (!s) return { state: "missing" as const, bitrate: 0, errors: 0 };
    const own = s.pids.flatMap((p) => this.pids.get(p) ?? []);
    const bitrate = own.reduce((n, p) => n + p.bytes * 8, 0);
    const errors = own.reduce((n, p) => n + p.continuity + p.transport, 0);
    // Teletext and subtitles pause, but some part of a live channel arrives many times a second.
    if (!own.some((p) => p.seenMs <= 1500)) return { state: "silent" as const, bitrate: 0, errors };
    if (s.scrambled && !this.cam?.ready && own.some((p) => p.scrambled > 0)) return { state: "scrambled" as const, bitrate, errors };
    return { state: "ok" as const, bitrate, errors };
  }
}

type Switching = { on: "main" | "backup"; badSince: number | null; goodSince: number | null; moves: number[] };

/** One engine process per input. Changing the channel list reloads it, so channels already playing are not interrupted. */
export class Engine {
  config: Config = EMPTY;
  private lines = new Map<string, Line>();
  private switching = new Map<string, Switching>();
  private guides = new Map<string, Programme[]>();
  private readonly now: () => number;
  private chain: Promise<void> = Promise.resolve();
  private lastPoint = 0;
  private lastGuide = -Infinity;
  private applied = 0;
  private timers: NodeJS.Timeout[] = [];

  constructor(private readonly deps: Deps) { this.now = deps.now ?? Date.now; }

  start() {
    const every = (ms: number, f: () => Promise<void>) => this.timers.push(setInterval(() => void f().catch((e) => console.error("headend:", (e as Error).message)), ms));
    every(1_000, () => this.tick());
    every(15_000, () => this.readGuides());
  }
  async stop() {
    this.timers.forEach(clearInterval);
    await Promise.all([...this.lines.values()].map((l) => this.kill(l)));
  }

  apply(next: Config): Promise<void> {
    return this.serial(async () => {
      this.config = next;
      this.applied = this.now(); this.lastGuide = -Infinity;
      const wanted = new Map(next.inputs.map((i) => [i.id, i]));
      for (const [id, line] of this.lines) if (this.key(wanted.get(id)) !== line.key) { await this.kill(line); this.lines.delete(id); }
      for (const i of next.inputs) if (!this.lines.has(i.id)) this.lines.set(i.id, new Line(i, this.key(i), this.now()));
      // A rename doesn't restart anything.
      for (const [id, l] of this.lines) (l as { input: Input }).input = wanted.get(id)!;
      for (const id of this.switching.keys()) if (!next.services.some((s) => s.id === id && s.backup)) this.switching.delete(id);
      for (const id of this.guides.keys()) if (!next.services.some((s) => s.id === id)) this.guides.delete(id);
      await this.write();
      for (const l of this.lines.values()) if (l.input.enabled && !l.child) await this.launch(l);
    });
  }

  private serial(f: () => Promise<void>) { const run = this.chain.then(f); this.chain = run.catch(() => {}); return run; }
  /** Anything in here changing means the engine has to start again. */
  private key = (i?: Input) => (i ? JSON.stringify([i.enabled, i.source, this.config.output]) : "");
  private files = (id: string) => ({ config: path.join(this.deps.dir, id + ".conf"), socket: path.join(this.deps.dir, id + ".sock") });
  private on = (s: Service) => this.switching.get(s.id)?.on ?? "main";

  private async write() {
    const local = this.deps.address(this.config.output.interfaceName);
    for (const l of this.lines.values()) {
      // Without a TV port nothing is sent anywhere, but the input still runs so its channels can be listed.
      const text = local ? outputFile(this.config, l.input.id, local, this.on) : "";
      if (l.written === text) continue;
      const { config, socket } = this.files(l.input.id);
      await fs.writeFile(config, text, { mode: 0o640 });
      await this.deps.share?.(config);
      l.written = text;
      if (l.child) await this.deps.ask(socket, "reload");
    }
  }

  private async launch(l: Line) {
    const s = l.input.source, now = this.now();
    const fail = (fault: InputState) => { l.fault = fault; l.retryAt = now + RETRY[Math.min(l.failures++, RETRY.length - 1)]; };
    if (s.type === "tuner" && !this.deps.hasTuner(s.adapter, s.frontend)) return fail("no-tuner");
    if (s.type === "ip" && s.interfaceName && !this.deps.address(s.interfaceName)) return fail("no-port");
    const files = this.files(l.input.id);
    await fs.rm(files.socket, { force: true });
    l.fault = null; l.started = now; l.tables = new Tables();
    const child = this.deps.spawn(engineArgs(l.input, this.config.output, files, this.deps.address));
    l.child = child;
    child.stdout?.setEncoding("utf8").on("data", (c: string) => l.read(c));
    child.stderr?.resume();
    const ended = (fault: InputState) => { if (l.child !== child) return; l.stopped(); fail(fault); };
    child.once("error", (e: NodeJS.ErrnoException) => ended(e.code === "ENOENT" ? "no-engine" : "failed"));
    child.once("exit", () => ended("failed"));
  }

  private async kill(l: Line) {
    const child = l.child;
    l.stopped();
    if (!child || child.exitCode !== null || child.signalCode) return;
    await new Promise<void>((done) => {
      const force = setTimeout(() => child.kill("SIGKILL"), 2_000);
      child.once("exit", () => { clearTimeout(force); done(); });
      child.kill("SIGTERM");
    });
  }

  /** Every second: read counters, restart what stopped, and move channels to or from their backup. */
  tick(): Promise<void> {
    return this.serial(async () => {
      const now = this.now();
      await Promise.all([...this.lines.values()].map(async (l) => {
        if (!l.child) { if (l.input.enabled && now >= l.retryAt) await this.launch(l); return; }
        const xml = await this.deps.ask(this.files(l.input.id).socket, "get_pids");
        if (xml) l.poll(xml, now);
        if (l.locked && now - l.started > 60_000) l.failures = 0;
      }));
      this.moveChannels(now);
      await this.write();
      if (now - this.lastPoint >= 60_000) {
        this.lastPoint = now;
        for (const l of this.lines.values()) l.history = [...l.history, { t: now, strength: l.strength, quality: l.quality, errors: l.errors("continuity") + l.errors("transport"), mbps: l.bitrate / 1e6, ok: l.state(now) === "ok" }].slice(-HISTORY);
      }
    });
  }

  private moveChannels(now: number) {
    for (const s of this.config.services) {
      if (!s.backup) continue;
      const w = this.switching.get(s.id) ?? { on: "main", badSince: null, goodSince: null, moves: [] } as Switching;
      this.switching.set(s.id, w);
      const good = (inputId: string, sid: number) => this.lines.get(inputId)?.service(sid, now).state === "ok";
      const main = good(s.inputId, s.sid), backup = good(s.backup.inputId, s.backup.sid);
      w.badSince = main ? null : w.badSince ?? now;
      w.goodSince = main ? w.goodSince ?? now : null;
      w.moves = w.moves.filter((t) => now - t < 3_600_000);
      const move = (on: Switching["on"]) => { w.on = on; w.moves.push(now); };
      if (w.on === "main" && backup && w.badSince !== null && now - w.badSince >= TAKE_OVER_MS) move("backup");
      // Going back is a choice, not a rescue, so it stops once a poor signal has moved the channel too often.
      else if (w.on === "backup" && main && (!backup || (now - w.goodSince! >= RETURN_MS && w.moves.length < MAX_SWITCHES))) move("main");
    }
  }

  async readGuides(force = false) {
    const now = this.now();
    // A new channel's guide fills over the first minutes, so look more often then.
    if (!force && now - this.lastGuide < (now - this.applied < 10 * 60_000 ? 60_000 : 10 * 60_000)) return;
    if (![...this.lines.values()].some((l) => l.state(now) === "ok")) return;
    this.lastGuide = now;
    for (const s of this.config.services) {
      const from = this.on(s) === "backup" && s.backup ? s.backup : s;
      if (this.lines.get(from.inputId)?.state(now) !== "ok") continue;
      const socket = this.files(from.inputId).socket;
      const [later, soon] = [await this.deps.ask(socket, "get_eit_schedule", String(from.sid)), await this.deps.ask(socket, "get_eit_pf", String(from.sid))];
      const rows = readGuide((later ?? "") + (soon ?? ""));
      if (rows.length) this.guides.set(s.id, rows);
    }
  }
  guide() { return Object.fromEntries(this.guides); }

  history(id: string): Point[] | null { return this.lines.get(id)?.history ?? null; }
  camSocket(id: string): string | null { return this.lines.get(id)?.child ? this.files(id).socket : null; }

  status() {
    const now = this.now();
    return {
      revision: this.config.revision,
      sending: !!this.deps.address(this.config.output.interfaceName),
      inputs: [...this.lines.values()].map((l) => {
        const watched = new Set(this.config.services.filter((s) => s.inputId === l.input.id).map((s) => s.sid));
        const view = l.tables.view(), state = l.state(now);
        return {
          id: l.input.id, state, restarts: l.failures, signal: l.strength === null ? null : { strength: Math.round(l.strength), quality: Math.round(l.quality ?? 0), ber: l.ber ?? 0 },
          bitrate: l.bitrate, cam: l.cam, checks: state === "off" ? [] : l.checks(watched), ...view,
          services: view.services.map(({ pids: _pids, pmtPid: _pmt, ...s }) => ({ ...s, ...l.service(s.sid, now) })),
        };
      }),
      services: this.config.services.map((s) => {
        const on = this.on(s), from = on === "backup" && s.backup ? s.backup : s;
        const reading = this.lines.get(from.inputId)?.service(from.sid, now) ?? { state: "no-signal" as const, bitrate: 0, errors: 0 };
        return { id: s.id, on, ...reading, moves: this.switching.get(s.id)?.moves.length ?? 0, programmes: this.guides.get(s.id)?.length ?? 0 };
      }),
    };
  }
}
