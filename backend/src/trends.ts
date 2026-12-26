import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { monthQuery, readMonth, type Readings } from "./month.js";

/** The order is also the order in the database, so only ever add at the end. Counts and speeds: no room, guest or device. */
export const METRICS = ["tvs", "tvsUp", "casts", "castsUp", "casting", "phones", "guests", "down", "up", "tablets", "tabletsUp",
  "threats", "blocked", "channels", "channelsDown", "requests", "occupied", "rating", "mendedCasting", "mendedTv", "mendedNetwork", "roomsReset"] as const;
export type Metric = (typeof METRICS)[number];
export const HOTEL_READINGS: Readings = { rows: Prisma.sql`"HotelSample"`, names: METRICS, hotels: 1, perHour: 12, counted: true };
/** Null or missing means it could not be read, which is never the same as zero. */
export type Reading = Partial<Record<Metric, number | null>>;

export const STEP = 5 * 60_000;
const DAY = 86_400_000, KEEP = 400 * DAY;
export const RANGES = { "24h": [DAY, STEP], "7d": [7 * DAY, 30 * 60_000], "30d": [30 * DAY, 2 * 3_600_000], "90d": [90 * DAY, 6 * 3_600_000], "1y": [365 * DAY, DAY] } as const;
export type Range = keyof typeof RANGES;

export const valuesOf = (names: readonly string[], r: Record<string, number | null | undefined>) =>
  Prisma.sql`ARRAY[${Prisma.join(names.map((m) => { const v = r[m]; return typeof v === "number" && Number.isFinite(v) ? Prisma.sql`${v}::real` : Prisma.sql`NULL::real`; }))}]::real[]`;
const place = (names: readonly string[], m: string) => names.indexOf(m) + 1;

/** Each source fails on its own, so one service that is down leaves a gap only in its own lines. */
export async function gather(sources: (() => Promise<Reading>)[]): Promise<Reading> {
  const parts = await Promise.allSettled(sources.map((s) => s()));
  return Object.assign({}, ...parts.map((p) => (p.status === "fulfilled" ? p.value : {})));
}

type Row = { t: Date } & Record<string, number | null | Date>;
const round = (v: unknown) => (typeof v === "number" ? Math.round(v * 100) / 100 : null);
/** Averages for each step of the range, with a gap where nothing was recorded, and the highest single reading. */
export async function readTrends(db: PrismaClient, range: Range, now = Date.now()) {
  const [length, step] = RANGES[range], end = Math.floor(now / step) * step + step, start = end - length;
  const bin = Prisma.sql`date_bin(${step + " milliseconds"}::interval, "at", ${new Date(start)}::timestamp)`;
  const cols = METRICS.map((m, i) => Prisma.sql`avg("values"[${Prisma.raw(String(i + 1))}])::float8 AS ${Prisma.raw(`"${m}"`)}, max("values"[${Prisma.raw(String(i + 1))}])::float8 AS ${Prisma.raw(`"${m}Top"`)}`);
  const rows = await db.$queryRaw<Row[]>`SELECT ${bin} AS t, ${Prisma.join(cols)} FROM "HotelSample" WHERE "at">=${new Date(start)} AND "at"<${new Date(end)} GROUP BY 1`;
  const found = new Map(rows.map((r) => [+r.t, r])), times = Array.from({ length: Math.round(length / step) }, (_, i) => start + i * step).filter((t) => t <= now);
  const series = {} as Record<Metric, (number | null)[]>, top = {} as Record<Metric, { value: number; at: number } | null>;
  for (const m of METRICS) {
    series[m] = times.map((t) => round(found.get(t)?.[m]));
    top[m] = rows.reduce<{ value: number; at: number } | null>((best, r) => { const v = r[m + "Top"]; return typeof v === "number" && (!best || v > best.value) ? { value: round(v)!, at: +r.t } : best; }, null);
  }
  return { range, step, times, series, top };
}

/** The usual week: the average for each hour, over the last four weeks, in the hotel's own time. Monday first. */
export async function readWeek(db: PrismaClient, metric: Metric, zone: string, now = Date.now()) {
  const value = Prisma.raw(`"values"[${place(METRICS, metric)}]`);
  const rows = await db.$queryRaw<{ d: number; h: number; v: number | null }[]>`
    SELECT extract(isodow FROM local)::int AS d, extract(hour FROM local)::int AS h, avg(v)::float8 AS v FROM (
      SELECT "at" AT TIME ZONE 'UTC' AT TIME ZONE ${zone} AS local, ${value} AS v FROM "HotelSample" WHERE "at">=${new Date(now - 28 * DAY)} AND "at"<=${new Date(now)}
    ) s GROUP BY 1,2`;
  const hours: (number | null)[] = Array(168).fill(null);
  for (const r of rows) hours[(r.d - 1) * 24 + r.h] = round(r.v);
  return { metric, zone, hours };
}

export async function saveSample(db: PrismaClient, reading: Reading, now = Date.now()) {
  await db.$executeRaw`INSERT INTO "HotelSample" ("at","values") VALUES (${new Date(Math.floor(now / STEP) * STEP)},${valuesOf(METRICS, reading)}) ON CONFLICT ("at") DO NOTHING`;
}

export function registerTrends(app: FastifyInstance, db: PrismaClient, sources: (() => Promise<Reading>)[]) {
  const view = { preHandler: requirePermission("system.view") };
  let latest: { at: number; reading: Reading } | undefined, timer: NodeJS.Timeout, stopped = false;
  app.get("/api/ops/trends", view, async (req, reply) => {
    const q = z.object({ range: z.enum(Object.keys(RANGES) as [Range]).default("24h") }).safeParse(req.query);
    return q.success ? readTrends(db, q.data.range) : reply.badRequest("Choose 24h, 7d, 30d, 90d or 1y.");
  });
  app.get("/api/ops/trends/week", view, async (req, reply) => {
    const q = z.object({ metric: z.enum(METRICS) }).safeParse(req.query);
    return q.success ? readWeek(db, q.data.metric, Intl.DateTimeFormat().resolvedOptions().timeZone) : reply.badRequest("Unknown reading.");
  });
  app.get("/api/ops/month", view, async (req, reply) => {
    const q = z.object({ month: monthQuery.month }).safeParse(req.query);
    return q.success ? readMonth(db, HOTEL_READINGS, q.data.month, Intl.DateTimeFormat().resolvedOptions().timeZone) : reply.badRequest("Choose a month.");
  });
  async function take() {
    const now = Date.now();
    try {
      const reading = await gather(sources);
      latest = { at: now, reading };
      await saveSample(db, reading, now);
      if (now % DAY < STEP) await db.$executeRaw`DELETE FROM "HotelSample" WHERE "at"<${new Date(now - KEEP)}`;
    } catch (error) {
      app.log.warn({ error }, "Could not save this reading for the charts");
    }
    if (!stopped) next();
  }
  // A few seconds after each five-minute mark, so every hotel's readings line up.
  const next = () => { timer = setTimeout(take, STEP - (Date.now() % STEP) + 2000).unref(); };
  app.addHook("onReady", async () => { timer = setTimeout(take, 20_000).unref(); });
  app.addHook("onClose", async () => { stopped = true; clearTimeout(timer); });
  return { latest: () => latest };
}
