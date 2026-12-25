import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { TestResult } from "./cast-test.js";

const sum = z.tuple([z.number(), z.number()]);
const day = z.object({ cast: z.number(), cuts: z.number(), reply: sum, wifi: sum });
const test = z.object({ at: z.number(), ok: z.boolean(), step: z.enum(["reach", "busy", "open", "play", "steady", "interrupted"]).nullable(), openMs: z.number().nullable(), playMs: z.number().nullable(), stalls: z.number(), message: z.string() });
const file = z.record(z.string(), z.object({ days: z.record(z.string(), day), tests: z.array(test) }));
type Day = z.infer<typeof day>;
const KEEP_DAYS = 30, KEEP_TESTS = 20, WEEK = 7, MAX_DEVICES = 10_000;

export type Reason = "cuts" | "wifi-weak" | "wifi-fair" | "slow" | "test-failed" | "test-stalled" | "test-slow";
export type Quality = { score: number | null; reasons: Reason[]; hours: number; cuts: number; replyMs: number | null; wifi: number | null; test: TestResult | null; days: { day: string; hours: number; cuts: number }[] };

/** How well casting works in one room, from what guests lived through this week and the last test. A Chromecast that is off is not a fault: guests switch TVs off. */
// The limits are ours, to be tuned with readings from real hotels.
export function judge(week: Day[], last: TestResult | null): Pick<Quality, "score" | "reasons" | "hours" | "cuts" | "replyMs" | "wifi"> {
  const add = (f: (d: Day) => number) => week.reduce((n, d) => n + f(d), 0), mean = (k: "reply" | "wifi") => { const n = add((d) => d[k][1]); return n ? Math.round(add((d) => d[k][0]) / n) : null; };
  const cuts = add((d) => d.cuts), hours = add((d) => d.cast) / 3600, replyMs = mean("reply"), wifi = mean("wifi"), lost: [Reason, number][] = [];
  if (cuts) lost.push(["cuts", Math.min(45, Math.round((cuts / Math.max(1, hours / 10)) * 10))]);
  if (wifi !== null && wifi < -67) lost.push(wifi < -75 ? ["wifi-weak", 25] : ["wifi-fair", 10]);
  if (replyMs !== null && replyMs > 150) lost.push(["slow", replyMs > 400 ? 20 : 10]);
  if (last && !last.ok) lost.push(["test-failed", 50]);
  else if (last?.stalls) lost.push(["test-stalled", 15]);
  else if (last && last.openMs! + last.playMs! > 12_000) lost.push(["test-slow", 10]);
  lost.sort((a, b) => b[1] - a[1]);
  const known = replyMs !== null || wifi !== null || !!last;
  return { score: known ? Math.max(0, 100 - lost.reduce((n, [, p]) => n + p, 0)) : null, reasons: lost.map(([r]) => r), hours, cuts, replyMs, wifi };
}

/** Daily readings and tests of every Chromecast. No app, title or guest is kept. */
export class CastQuality {
  private data: z.infer<typeof file> = {};
  private dirty = false;
  private writing: Promise<unknown> = Promise.resolve();
  constructor(private readonly file: string, private readonly dayOf: (at: Date) => string, private readonly now: () => number = Date.now) {}
  async load() {
    const text = await fs.readFile(this.file, "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw e; });
    // Old readings are worth less than casting itself, so a damaged file starts again.
    if (text) try { this.data = file.parse(JSON.parse(text)); } catch { this.data = {}; }
  }
  save() {
    if (!this.dirty) return this.writing;
    this.dirty = false;
    return (this.writing = this.writing.then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(this.file + ".new", JSON.stringify(this.data), { mode: 0o600 });
      await fs.rename(this.file + ".new", this.file);
    }).catch(() => { this.dirty = true; }));
  }
  private of(id: string) { if (!this.data[id] && Object.keys(this.data).length >= MAX_DEVICES) return null; return (this.data[id] ??= { days: {}, tests: [] }); }
  private today(id: string): Day | null {
    const d = this.of(id), key = this.dayOf(new Date(this.now()));
    if (!d) return null;
    this.dirty = true;
    if (!d.days[key]) { d.days[key] = { cast: 0, cuts: 0, reply: [0, 0], wifi: [0, 0] }; for (const old of Object.keys(d.days).sort().slice(0, -KEEP_DAYS)) delete d.days[old]; }
    return d.days[key];
  }
  casting(id: string, seconds: number) { const d = seconds > 0 && this.today(id); if (d) d.cast += seconds; }
  cut(id: string) { const d = this.today(id); if (d) d.cuts++; }
  reply(id: string, ms: number) { const d = this.today(id); if (d) { d.reply[0] += Math.min(ms, 10_000); d.reply[1]++; } }
  wifi(id: string, dbm: number) { const d = this.today(id); if (d) { d.wifi[0] += dbm; d.wifi[1]++; } }
  tested(id: string, r: TestResult) { const d = this.of(id); if (d) { d.tests = [...d.tests, r].slice(-KEEP_TESTS); this.dirty = true; } }
  /** Forgets Chromecasts that were removed. */
  keep(ids: Set<string>) { for (const id of Object.keys(this.data)) if (!ids.has(id)) { delete this.data[id]; this.dirty = true; } }
  view(id: string): Quality {
    const d = this.data[id], at = new Date(this.now()), last = d?.tests.at(-1) ?? null;
    const days = Array.from({ length: 14 }, (_, i) => this.dayOf(new Date(at.getFullYear(), at.getMonth(), at.getDate() - 13 + i, 12)));
    const week = days.slice(-WEEK).flatMap((k) => d?.days[k] ?? []);
    return { ...judge(week, last), test: last, days: days.map((k) => ({ day: k, hours: (d?.days[k]?.cast ?? 0) / 3600, cuts: d?.days[k]?.cuts ?? 0 })) };
  }
}
