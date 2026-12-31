import { randomInt } from "node:crypto";
import { USB_PORT, type PortsConfig } from "./types.js";
import { keep, kept } from "./kept.js";

/** [start, average delay in ms, share of checks lost in %, bytes in, bytes out]. Null means not checked. */
type Bucket = [number, number | null, number | null, number, number];
type Test = { at: number; down: number | null; up: number | null; error?: string };
type Line = { last?: [number, number]; day: Bucket[]; months: Record<string, [number, number]>; tests: Test[] };
type Saved = { nightly: boolean; lines: Record<string, Line> };
export type Tally = Map<string, { checks: number; lost: number; total: number }>;

const BUCKET = 5 * 60_000, KEEP = 288, MONTHS = 13, TESTS = 31;
export const COOLDOWN = 10 * 60_000;
/** The hotel's own calendar, which is what a provider's bill follows. */
const month = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

export interface LineOptions {
  file: string;
  counters: (portId: string) => Promise<[number, number] | null>;
  take: () => Tally;
  /** While true, a slow answer on this line is our own doing and must not move traffic to another line. */
  hold: (portId: string | null) => void;
  test: (address: string | undefined) => Promise<{ down: number; up: number }>;
  now?: () => number;
}

/** A day of delay, loss and use for each internet line, a year of monthly use, and its speed tests. */
export class LineLog {
  private saved?: Promise<Saved>;
  private writing: Promise<unknown> = Promise.resolve();
  private testing: string | null = null;
  private quiet: { day: string; at: number } | null = null;
  constructor(private o: LineOptions) {}
  private now = () => (this.o.now ?? Date.now)();
  /** Read once. Everyone changes the same copy. */
  private state() {
    return (this.saved ??= kept(this.o.file, (t) => JSON.parse(t) as Saved).catch(() => null).then((found) => (found?.lines ? found : { nightly: false, lines: {} })));
  }
  /** One at a time, because each goes through the same new file. */
  private write(nightly?: boolean) {
    const job = this.writing.then(async () => {
      const state = await this.state();
      const next = nightly ?? state.nightly;
      await keep(this.o.file, JSON.stringify({ ...state, nightly: next }));
      // A failed save must not change the active schedule or leak into the next history flush.
      state.nightly = next;
    });
    this.writing = job.catch(() => {});
    return job;
  }

  /** Called every minute. */
  async record(config: PortsConfig) {
    const s = await this.state(), at = this.now(), start = Math.floor(at / BUCKET) * BUCKET, checks = this.o.take();
    let closed = false;
    for (const p of config.ports.filter((v) => v.role === "WAN")) {
      const line = (s.lines[p.portId] ??= { day: [], months: {}, tests: [] }), read = await this.o.counters(p.portId);
      let down = 0, up = 0;
      if (read) {
        // Lower than before means the server restarted and counts from zero again.
        if (line.last) [down, up] = read.map((v, i) => (v >= line.last![i] ? v - line.last![i] : v));
        line.last = read;
      }
      const c = checks.get(p.portId), tail = line.day.at(-1);
      let b = tail?.[0] === start ? tail : undefined;
      if (!b) { line.day.push((b = [start, null, null, 0, 0])); closed = true; }
      if (c?.checks) {
        // Each minute counts the same inside its five minutes.
        const lost = (c.lost / c.checks) * 100, delay = c.checks > c.lost ? c.total / (c.checks - c.lost) : null, n = Math.max(1, Math.round((at - start) / 60_000));
        const mix = (old: number | null, v: number | null) => (v === null ? old : Math.round((old === null ? v : old + (v - old) / n) * 10) / 10);
        b[1] = mix(b[1], delay); b[2] = mix(b[2], lost);
      }
      b[3] += down; b[4] += up;
      line.day = line.day.filter((x) => x[0] > at - KEEP * BUCKET);
      const m = (line.months[month(at)] ??= [0, 0]);
      m[0] += down; m[1] += up;
      for (const old of Object.keys(line.months).sort().slice(0, -MONTHS)) delete line.months[old];
    }
    if (closed) await this.write();
    if (s.nightly) this.night(config, at);
  }

  /** Once a night, at a minute of its own between 2 and 5, so thousands of hotels don't test together. Never over USB, where it would use up mobile data. */
  private night(config: PortsConfig, at: number) {
    const d = new Date(at), day = d.toDateString();
    if (this.quiet?.day !== day) this.quiet = { day, at: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 2, randomInt(180)).getTime() };
    if (at < this.quiet.at || at > this.quiet.at + 30 * 60_000 || this.testing) return;
    this.quiet.at = 0;
    void (async () => { for (const p of config.ports) if (p.role === "WAN" && p.portId !== USB_PORT) await this.run(config, p.portId).catch(() => {}); })();
  }

  /** Null when it may start. */
  async refusal(config: PortsConfig, portId: string) {
    if (!config.ports.some((p) => p.portId === portId && p.role === "WAN")) return "That port is not an internet line.";
    if (this.testing) return "A speed test is already running.";
    const wait = ((await this.state()).lines[portId]?.tests.at(-1)?.at ?? 0) + COOLDOWN - this.now();
    return wait > 0 ? `This line was just tested. Try again in ${Math.ceil(wait / 60_000)} min.` : null;
  }
  async run(config: PortsConfig, portId: string) {
    const port = config.ports.find((p) => p.portId === portId && p.role === "WAN");
    if (!port || this.testing) return;
    this.testing = portId;
    const s = await this.state(), at = this.now();
    let result: Test;
    this.o.hold(portId);
    try { result = { at, ...(await this.o.test(port.staticWan?.address.split("/")[0])) }; } catch (e) { result = { at, down: null, up: null, error: (e as Error).message }; } finally { this.o.hold(null); this.testing = null; }
    const line = (s.lines[portId] ??= { day: [], months: {}, tests: [] });
    line.tests = [...line.tests, result].slice(-TESTS);
    await this.write();
  }
  nightly(on: boolean) { return this.write(on); }
  async read(config: PortsConfig) {
    const s = await this.state();
    return { nightly: s.nightly, testing: this.testing, bucket: BUCKET, lines: config.ports.filter((p) => p.role === "WAN").map(({ portId }) => { const { day = [], months = {}, tests = [] } = s.lines[portId] ?? {}; return { id: portId, day, months, tests }; }) };
  }
}
