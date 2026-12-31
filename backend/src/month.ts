import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";

const HOUR = 3_600_000;
export const monthQuery = {
  month: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/),
  zone: z.string().max(64).refine((v) => { try { new Intl.DateTimeFormat("en", { timeZone: v }); return true; } catch { return false; } }).default("UTC"),
};
/** Where the readings are. `perHour` is how many a full hour brings, for each hotel. */
export type Readings = { rows: Prisma.Sql; names: readonly string[]; hotels: number; perHour: number; counted: boolean };
/** A share of two readings, an average, or an amount over the whole month. */
const SHARE = { tvs: ["tvsUp", "tvs"], casts: ["castsUp", "casts"], tablets: ["tabletsUp", "tablets"] } as const;
const MEAN = ["casting", "phones", "guests", "occupied", "requests", "score", "delay", "rating"] as const;
/** What the platform did without anyone. An hour on the hub has always added these up. */
const MENDED = ["mendedCasting", "mendedTv", "mendedNetwork", "roomsReset"] as const;
type Hour = { day: string; at: Date; n: number } & Record<string, number | null>;
export type Figures = Record<string, number | null>;

const known = (v: unknown): v is number => typeof v === "number";
const round = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);
/** What a set of hours comes to. A number nobody could read stays unknown. */
export function figures(hours: Hour[], perHour: number, hotels: number): Figures {
  const both = (a: string, b: string) => hours.filter((h) => known(h[a]) && known(h[b]));
  const sum = (rows: Hour[], k: string) => rows.reduce((n, h) => n + (h[k] ?? 0), 0);
  const share = (part: string, whole: string) => { const rows = both(part, whole), all = sum(rows, whole); return all ? (sum(rows, part) / all) * 100 : null; };
  const of = (k: string) => hours.filter((h) => known(h[k]));
  const out: Figures = {};
  for (const [k, [part, whole]] of Object.entries(SHARE)) out[k] = share(part, whole);
  const lost = share("channelsDown", "channels");
  out.channels = lost === null ? null : 100 - lost;
  for (const k of MEAN) { const rows = of(k); out[k] = rows.length ? sum(rows, k) / rows.length : null; }
  // Mbps over the part of each hour that was measured, in gigabytes.
  for (const [k, from] of [["downGb", "down"], ["upGb", "up"]] as const) { const rows = of(from); out[k] = rows.length ? rows.reduce((n, h) => n + ((h[from]! * 3600) / 8000) * Math.min(1, h.n / (perHour * hotels || 1)), 0) : null; }
  for (const k of ["threats", "blocked", ...MENDED]) { const rows = of(k + "Sum"); out[k] = rows.length ? sum(rows, k + "Sum") : null; }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, round(v)]));
}

/** What was read in each hour between two moments. */
export async function readHours(db: PrismaClient, src: Readings, zone: string, from: Date, to: Date): Promise<Hour[]> {
  // Metric names become SQL aliases. They are application constants, never request data.
  if(src.names.some(name=>!/^[a-zA-Z][a-zA-Z0-9_]{0,50}$/.test(name)))throw Error("Invalid metric name");
  // Hotels are added up inside each hour; one hotel's own readings are averaged.
  const value = (k: string) => { const v = Prisma.raw(`"values"[${src.names.indexOf(k) + 1}]`); return Prisma.sql`${Prisma.raw(src.counted || k === "score" || k === "delay" || k === "rating" ? "avg" : "sum")}(${v})::float8 AS ${Prisma.raw(`"${k}"`)}`; };
  const top = (k: string) => Prisma.sql`max(${Prisma.raw(`"values"[${src.names.indexOf(k) + 1}]`)})::float8 AS ${Prisma.raw(`"${k}Top"`)}`;
  const total = (k: string) => Prisma.sql`sum(${Prisma.raw(`"values"[${src.names.indexOf(k) + 1}]`)})::float8 AS ${Prisma.raw(`"${k}Sum"`)}`;
  // The hub's hours held one reading in twelve until 2026-12-26, so a month there can't add up threats yet, and a peak is the busiest hour of all hotels together.
  const cols = [...src.names.map(value), ...(src.counted ? [top("casting"), top("guests"), total("threats"), total("blocked")] : []), ...MENDED.map(total)];
  return db.$queryRaw<Hour[]>`SELECT date_trunc('hour',s.at) AS at, to_char(date_trunc('hour',s.at) AT TIME ZONE 'UTC' AT TIME ZONE ${zone},'YYYY-MM-DD') AS day, count(*)::int AS n, ${Prisma.join(cols)}
    FROM ${src.rows} s WHERE s.at>=${from} AND s.at<${to} GROUP BY 1,2 ORDER BY 1`;
}

/** One calendar month in the hotel's own time, day by day, next to the month before it. */
export async function readMonth(db: PrismaClient, src: Readings, month: string, zone: string, now = Date.now()) {
  const first = Prisma.sql`${month + "-01"}::timestamp`, utc = (t: Prisma.Sql) => Prisma.sql`(${t} AT TIME ZONE ${zone} AT TIME ZONE 'UTC')`;
  const [edge] = await db.$queryRaw<{ before: Date; from: Date; to: Date }[]>`SELECT ${utc(Prisma.sql`(${first} - interval '1 month')`)} AS before, ${utc(first)} AS from, ${utc(Prisma.sql`(${first} + interval '1 month')`)} AS to`;
  const rows = await readHours(db, src, zone, edge.before, edge.to);
  const cut = +edge.from, mine = rows.filter((r) => +r.at >= cut), earlier = rows.filter((r) => +r.at < cut);
  const measured = (part: Hour[], from: number, to: number) => { const full = ((Math.min(to, now) - from) / HOUR) * src.perHour * src.hotels; return full > 0 ? Math.min(100, Math.round((part.reduce((n, h) => n + h.n, 0) / full) * 100)) : 0; };
  const make = (part: Hour[]) => figures(part, src.perHour, src.hotels);
  const days = new Map<string, Hour[]>();
  for (const r of mine) days.set(r.day, [...(days.get(r.day) ?? []), r]);
  const peak = (k: string) => mine.reduce<{ value: number; at: number } | null>((best, h) => { const v = h[k + "Top"] ?? h[k]; return known(v) && (!best || v > best.value) ? { value: Math.round(v), at: +h.at } : best; }, null);
  const [y, m] = month.split("-").map(Number), length = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    month, zone, from: cut, to: +edge.to, complete: now >= +edge.to, hotels: src.hotels,
    now: { measured: measured(mine, cut, +edge.to), figures: make(mine) }, before: { measured: measured(earlier, +edge.before, cut), figures: make(earlier) },
    peaks: { casting: peak("casting"), guests: peak("guests") },
    days: Array.from({ length }, (_, i) => { const date = `${month}-${String(i + 1).padStart(2, "0")}`, part = days.get(date); return { date, figures: part ? make(part) : null }; }),
  };
}
