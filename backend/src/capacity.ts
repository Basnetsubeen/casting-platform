import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { requirePermission } from "./auth.js";
import type { LineDay } from "./auto-share.js";
import { Refused, type Past, type ReviewItem, type ReviewSource } from "./review.js";
import { METRICS } from "./trends.js";

const ID = "capacity", DAY = 86_400_000, HOUR = 3_600_000, KEEP = 400, GONE = 30, WEEKS = 26, WARN = 60, PLANNED = 60;
export type Kind = "line" | "addresses" | "storage" | "power";
/** Above this share, a thing counts as nearly full. A line answers slowly before it is full, so it counts sooner. */
const FULL = { line: 0.85, addresses: 0.9, storage: 0.9, power: 0.9 } satisfies Record<Kind, number>;
export interface Reading { key: string; kind: Kind; name: string; unit: string; value: number; limit: number; /** Left out means today. */ day?: string }
export type Forecast = { state: "learning"; days: number } | { state: "steady" | "full" | "later"; now: number; weekly: number }
  | { state: "filling"; now: number; weekly: number; inDays: number; early: number; /** Null when it may never fill. */ late: number | null };

const middle = (v: number[]) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const part = (v: number[], share: number) => [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * share))];
const number = (day: string) => Math.floor(Date.parse(day + "T00:00:00Z") / DAY);

/**
 * When the use of something reaches the share that counts as full. One value for each week: the middle of its three
 * busiest days, so weekends count and one big event doesn't. The growth is the middle of the growth between every two
 * weeks (Theil-Sen), which a few odd weeks can't bend.
 */
export function forecast(points: [day: string, value: number][], limit: number, share: number, today: string): Forecast {
  const end = number(today), by = new Map<number, number[]>(), known = points.filter(([d]) => number(d) < end && number(d) >= end - WEEKS * 7);
  for (const [d, v] of known) { const w = Math.ceil((end - number(d)) / 7); by.set(w, [...(by.get(w) ?? []), v]); }
  const weeks = [...by].filter(([, v]) => v.length >= 5).map(([w, v]) => ({ x: -w, y: middle([...v].sort((a, b) => b - a).slice(0, 3)) }));
  if (weeks.length < 4) return { state: "learning", days: known.length };
  const slopes = weeks.flatMap((a) => weeks.filter((b) => b.x > a.x).map((b) => (b.y - a.y) / (b.x - a.x))), weekly = middle(slopes), now = Math.max(0, middle(weeks.map((w) => w.y - weekly * (w.x + 1)))), goal = limit * share, base = { now, weekly };
  if (now >= goal) return { state: "full", ...base };
  // Growth has to show between most weeks, and to matter within a year.
  if (weekly * 52 < limit * 0.05 || slopes.filter((s) => s > 0).length < slopes.length * 0.7) return { state: "steady", ...base };
  const when = (slope: number) => Math.round(((goal - now) / slope) * 7), slow = part(slopes, 0.25), inDays = when(weekly);
  if (inDays > 2 * 365) return { state: "later", ...base };
  return { state: "filling", ...base, inDays, early: when(part(slopes, 0.75)), late: slow > 0 && when(slow) < 3 * 365 ? when(slow) : null };
}

/** The date in the hotel's own time. */
export const dayOf = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
/** What the last speed tests agree on, or 0 when it was never tested. */
export const lineSpeed = (l: LineDay, way: "down" | "up") => { const v = l.tests.flatMap((t) => (t[way] ? [t[way]!] : [])).slice(-5); return v.length ? middle(v) : 0; };
/** The speed a line went above for only half an hour of the day, without its speed tests. */
export function busyLevels(line: LineDay, dayOf: (at: number) => string): { day: string; down: number; up: number }[] {
  const by = new Map<string, LineDay["day"]>(), STEP = 5 * 60_000;
  for (const b of line.day) if (!line.tests.some((t) => t.at > b[0] - 60_000 && t.at < b[0] + STEP)) by.set(dayOf(b[0]), [...(by.get(dayOf(b[0])) ?? []), b]);
  const level = (v: number[]) => Math.round((part(v, 0.98) * 8) / (STEP / 1000) / 1e5) / 10;
  return [...by].map(([day, b]) => ({ day, down: level(b.map((x) => x[3])), up: level(b.map((x) => x[4])) }));
}
/** The same for days before this was kept, from the hotel's own readings of all lines together. */
export async function pastLine(db: PrismaClient, way: "down" | "up", zone: string, now: number): Promise<[string, number][]> {
  const value = Prisma.raw(`"values"[${METRICS.indexOf(way) + 1}]`);
  const rows = await db.$queryRaw<{ day: string; v: number }[]>`SELECT to_char("at" AT TIME ZONE 'UTC' AT TIME ZONE ${zone}, 'YYYY-MM-DD') AS day, percentile_disc(0.98) WITHIN GROUP (ORDER BY ${value})::float8 AS v
    FROM "HotelSample" WHERE "at">=${new Date(now - WEEKS * 7 * DAY)} AND "at"<${new Date(now)} AND ${value} IS NOT NULL GROUP BY 1 HAVING count(*)>=48 ORDER BY 1`;
  return rows.map((r) => [r.day, Math.round(r.v * 10) / 10]);
}

interface Item { kind: Kind; name: string; unit: string; limit: number; days: [string, number][]; /** When it was first seen to be urgent. */ since?: number; settled?: { by: string; at: number; note: string } }
interface Kept { at: number; items: Record<string, Item>; past: Past[] }
export interface CapacityHands { read: () => Promise<Reading[]>; /** Days before this was kept. Empty when they don't fit this one thing. */ past: (key: string) => Promise<[string, number][]> }
const NEXT = {
  line: "Order a faster line, or let guest speeds follow the line under Gateway, Speed limits.", addresses: "Make the network’s address range bigger, or its lease shorter, under Network, DHCP.",
  storage: "Delete films and pictures nobody uses, or fit a bigger disk.", power: "Move an access point to another switch, or fit one with a bigger power supply.",
} satisfies Record<Kind, string>;
const ahead = (days: number) => (days < 14 ? "within two weeks" : days < 70 ? `in about ${Math.round(days / 7)} weeks` : `in about ${Math.round(days / 30.4)} months`);

/** What will be full next in this hotel, and when, early enough to order something. */
export function registerCapacity(app: FastifyInstance, db: PrismaClient, hands: CapacityHands, now: () => number = Date.now) {
  const load = async (): Promise<Kept> => ({ at: 0, items: {}, past: [], ...((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as Partial<Kept> | undefined) });
  const save = async (k: Kept) => { const payload = JSON.parse(JSON.stringify({ ...k, past: k.past.slice(0, 50) })); await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } }); };
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T,>(work: () => Promise<T>): Promise<T> => { const run = queue.then(work); queue = run.catch(() => undefined); return run; };

  const see = (it: Item) => forecast(it.days, it.limit, FULL[it.kind], dayOf(now())), urgent = (f: Forecast) => f.state === "full" || (f.state === "filling" && f.inDays <= WARN);

  const round = () => serial(async () => {
    const k = await load(), today = dayOf(now());
    for (const r of await hands.read()) {
      if (!(r.limit > 0) || !Number.isFinite(r.value)) continue;
      const old = k.items[r.key], it = (k.items[r.key] = { ...old, kind: r.kind, name: r.name, unit: r.unit, limit: r.limit, days: old?.days ?? (await hands.past(r.key).catch(() => [])).filter(([d]) => d < today) });
      const day = r.day ?? today, at = it.days.find(([d]) => d === day);
      if (at) at[1] = Math.max(at[1], r.value); else it.days.push([day, r.value]);
      it.days = it.days.sort((a, b) => a[0].localeCompare(b[0])).slice(-KEEP);
    }
    // A line or network that was removed. A source that is only silent comes back before this.
    for (const [key, it] of Object.entries(k.items)) if (number(today) - number(it.days.at(-1)![0]) > GONE) delete k.items[key];
    for (const it of Object.values(k.items)) it.since = urgent(see(it)) ? it.since ?? now() : undefined;
    await save({ ...k, at: now() });
  });

  app.get("/api/ops/capacity", { preHandler: requirePermission("network.manage") }, async (_req, reply) => {
    const k = await load(), rank = (f: Forecast) => (f.state === "full" ? 0 : f.state === "filling" ? f.inDays + 1 : f.state === "later" ? 1e4 : f.state === "steady" ? 2e4 : 3e4);
    return reply.header("Cache-Control", "no-store").send({ at: k.at || null, items: Object.entries(k.items).map(([id, it]) => ({ id, kind: it.kind, name: it.name, unit: it.unit, limit: it.limit, full: FULL[it.kind], next: NEXT[it.kind], points: it.days.slice(-WEEKS * 7), forecast: see(it), planned: it.settled && now() - it.settled.at < PLANNED * DAY ? it.settled : null })).sort((a, b) => rank(a.forecast) - rank(b.forecast) || a.name.localeCompare(b.name)) });
  });

  const review: ReviewSource = {
    id: "capacity", name: "What fills up next", needs: "network.manage", kind: "service",
    async list() {
      const k = await load();
      return { past: k.past, items: Object.entries(k.items).flatMap(([id, it]): ReviewItem[] => {
        const f = see(it); if (!urgent(f) || f.state === "learning") return [];
        const show = (v: number) => Math.round(v).toLocaleString("en");
        return [{ id, product: "gateway", at: it.since ?? k.at, level: "warning", title: `${it.name}: nearly full${f.state === "filling" ? " " + ahead(f.inDays) : ""}`, detail: `Busy days use ${show(f.now)} of ${show(it.limit)} ${it.unit}${f.state === "filling" ? `, and ${show(f.weekly * 4.35)} more each month` : ""}. ${NEXT[it.kind]}`,
          facts: [{ label: "In use on busy days", value: `${Math.round((f.now / it.limit) * 100)}%` }, { label: "Counts as nearly full at", value: `${FULL[it.kind] * 100}%` }], choices: [{ id: "planned", label: "It’s planned", does: `It leaves this list for ${PLANNED} days. If it is still filling up then, it comes back.` }],
          ...(it.settled && now() - it.settled.at < PLANNED * DAY ? { settled: it.settled } : {}), alert: "Something in the hotel will soon be full" }];
      }) };
    },
    decide: (id, choice, who, note) => serial(async () => {
      const k = await load(), it = k.items[id];
      if (!it) throw new Refused(409, "This is already settled. Reload the page.");
      if (choice !== "planned") throw new Refused(400, "Choose one of the answers shown.");
      it.settled = { by: who.name, at: now(), note };
      k.past.unshift({ id: `${id}/${now()}`, at: now(), by: who.name, product: "gateway", title: `${it.name} is filling up`, decision: "Planned", note });
      await save(k);
    }),
  };
  return { round, review, start() { const go = () => void round().catch((error: unknown) => app.log.warn({ error }, "What fills up next could not be worked out")); setTimeout(go, 2 * 60_000).unref(); const timer = setInterval(go, HOUR); timer.unref(); return timer; } };
}
