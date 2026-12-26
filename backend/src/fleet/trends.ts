import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { monthQuery, readMonth } from "../month.js";
import { METRICS, valuesOf } from "../trends.js";
import { branch, hotelId, visibility } from "./access.js";

const HOUR = 3_600_000, KEEP = 100 * 24 * HOUR; // last month in full, and the one before it to compare with
/** A hotel's newest five-minute reading: counts and speeds only. */
export const usage = z.strictObject({ at: z.number().int().positive(), values: z.partialRecord(z.enum(METRICS), z.number().min(0).max(1e9).nullable()) });
export type Usage = z.infer<typeof usage>;

/** The hub's own two come first, so the hotel's list can grow at its end. */
const NAMES = ["score", "delay", ...METRICS] as const;
type Name = (typeof NAMES)[number];
/** How to combine hotels: a total, except where a total means nothing. */
const MEAN = new Set<Name>(["score", "delay", "rating"]);
const RANGES = { "24h": [24, 1], "7d": [168, 1], "30d": [720, 3], "60d": [1440, 6] } as const;
const col = (n: Name) => Prisma.raw(`"values"[${NAMES.indexOf(n) + 1}]`);

/** Each hotel's newest security rating, unless it is over two hours old. */
export async function latestRatings(db: PrismaClient, ids: string[], now: number) {
  if (!ids.length) return new Map<string, number | null>();
  const rows = await db.$queryRaw<{ id: string; v: number | null }[]>`SELECT DISTINCT ON ("hotelId") "hotelId" AS id, ${col("rating")}::float8 AS v FROM "FleetSample"
    WHERE "hotelId" IN (${Prisma.join(ids)}) AND "at">${new Date(now - 2 * HOUR)} ORDER BY "hotelId","hour" DESC`;
  return new Map(rows.map((r) => [r.id, r.v]));
}

/** What the traffic inspection found and blocked at each hotel in the last 24 hours. A hotel that measured nothing has no entry. */
export async function dayOfThreats(db: PrismaClient, ids: string[], now: number) {
  if (!ids.length) return new Map<string, { threats: number; blocked: number }>();
  const rows = await db.$queryRaw<{ id: string; threats: number; blocked: number }[]>`SELECT "hotelId" AS id, sum(${col("threats")})::int AS threats, coalesce(sum(${col("blocked")}),0)::int AS blocked FROM "FleetSample"
    WHERE "hotelId" IN (${Prisma.join(ids)}) AND "hour">${new Date(now - 24 * HOUR)} AND ${col("threats")} IS NOT NULL GROUP BY 1`;
  return new Map(rows.map(({ id, ...r }) => [id, r]));
}

/** Counts of what happened in five minutes. An hour adds them up. Everything else is a state, where the newest reading is the answer. */
const ADDED = new Set<Name>(["threats", "blocked", "mendedCasting", "mendedTv", "mendedNetwork", "roomsReset"]);
const merged = Prisma.join(NAMES.map((n) => (ADDED.has(n) ? Prisma.sql`coalesce(s.${col(n)}+excluded.${col(n)}, s.${col(n)}, excluded.${col(n)})` : Prisma.sql`excluded.${col(n)}`)));

/** One row an hour, holding the newest reading in it. A report that brings nothing new writes nothing. */
export async function saveUsage(tx: Prisma.TransactionClient, id: string, u: Usage, hub: { score: number | null; delay: number | null }, simulated: boolean) {
  await tx.$executeRaw`INSERT INTO "FleetSample" AS s ("hotelId","hour","at","simulated","values")
    VALUES (${id},${new Date(Math.floor(u.at / HOUR) * HOUR)},${new Date(u.at)},${simulated},${valuesOf(NAMES, { ...u.values, ...hub })})
    ON CONFLICT ("hotelId","hour") DO UPDATE SET "at"=excluded."at","simulated"=excluded."simulated","values"=ARRAY[${merged}]::real[] WHERE excluded."at">s."at"`;
}
export const pruneUsage = (db: PrismaClient, now: number) => db.$executeRaw`DELETE FROM "FleetSample" WHERE ctid IN
  (SELECT ctid FROM "FleetSample" WHERE "hour"<${new Date(now - KEEP)} ORDER BY "hour" LIMIT 5000 FOR UPDATE SKIP LOCKED)`;

const brand = z.string().max(80).transform((v) => v.trim() || null).optional();
const search = z.object({ range: z.enum(Object.keys(RANGES) as [keyof typeof RANGES]).default("24h"), brand, ...branch });
const round = (v: number | null | undefined) => (typeof v === "number" ? Math.round(v * 100) / 100 : null);

export function registerFleetTrends(app: FastifyInstance, db: PrismaClient, guard: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) {
  const read = { preHandler: guard };
  app.get("/api/fleet/trends", read, async (req, reply) => {
    const q = search.safeParse(req.query);
    if (!q.success) return reply.badRequest("Choose 24h, 7d, 30d or 60d.");
    const [hours, every] = RANGES[q.data.range], now = Date.now(), step = every * HOUR, last = Math.floor(now / step) * step, first = last - (hours / every - 1) * step;
    const scope = visibility(req.account!, q.data).sql(q.data.brand);
    // Longer ranges read one hour in three or six, so a year-long estate stays quick to chart.
    const cols = NAMES.map((n) => Prisma.sql`${Prisma.raw(MEAN.has(n) ? "avg" : "sum")}(${col(n)})::float8 AS ${Prisma.raw(`"${n}"`)}`);
    const rows = await db.$queryRaw<({ t: Date; hotels: number } & Record<Name, number | null>)[]>`
      SELECT "hour" AS t, count(*)::int AS hotels, ${Prisma.join(cols)} FROM "FleetSample"
      WHERE "hour">=${new Date(first)} AND "hour"<=${new Date(last)} AND extract(hour FROM "hour")::int % ${every} = 0
        AND "hotelId" IN (SELECT id FROM "FleetHotel" ${scope}) GROUP BY 1`;
    const found = new Map(rows.map((r) => [+r.t, r])), times = Array.from({ length: hours / every }, (_, i) => first + i * step);
    const pick = (n: Name | "hotels") => times.map((t) => round(found.get(t)?.[n]));
    return { range: q.data.range, step, times, hotels: pick("hotels"), series: Object.fromEntries(NAMES.map((n) => [n, pick(n)])) as Record<Name, (number | null)[]> };
  });
  app.get("/api/fleet/month", read, async (req, reply) => {
    const q = z.object({ ...monthQuery, brand, ...branch }).safeParse(req.query);
    if (!q.success) return reply.badRequest("Choose a month.");
    const { month, zone } = q.data, scope = visibility(req.account!, q.data).sql(q.data.brand);
    const list = await db.$queryRaw<{ id: string; name: string }[]>`SELECT id, name FROM "FleetHotel" ${scope}`;
    if (!list.length) return reply.notFound("No hotels here.");
    const rows = Prisma.sql`(SELECT "hour" AS at, "values" FROM "FleetSample" WHERE "hotelId" IN (SELECT id FROM "FleetHotel" ${scope}))`;
    const report = await readMonth(db, { rows, names: NAMES, hotels: list.length, perHour: 1, counted: false }, month, zone);
    if (list.length === 1) return { ...report, name: list[0].name, worst: [] };
    const part = (a: Name, b: Name) => Prisma.sql`(sum(${col(a)}) FILTER (WHERE ${col(b)} IS NOT NULL) / nullif(sum(${col(b)}) FILTER (WHERE ${col(a)} IS NOT NULL),0) * 100)::float8`;
    const by = await db.$queryRaw<{ id: string; n: number; score: number | null; tvs: number | null; casts: number | null; casting: number | null; guests: number | null }[]>`
      SELECT "hotelId" AS id, count(*)::int AS n, avg(${col("score")})::float8 AS score, ${part("tvsUp", "tvs")} AS tvs, ${part("castsUp", "casts")} AS casts, avg(${col("casting")})::float8 AS casting, avg(${col("guests")})::float8 AS guests
      FROM "FleetSample" WHERE "hour">=${new Date(report.from)} AND "hour"<${new Date(report.to)} AND "hotelId" IN (SELECT id FROM "FleetHotel" ${scope}) GROUP BY 1`;
    // Hotels that sent nothing come first: silence is the thing to look at.
    const found = new Map(by.map((r) => [r.id, r])), hours = Math.max(1, (Math.min(report.to, Date.now()) - report.from) / HOUR);
    const worst = list.map(({ id, name }) => { const r = found.get(id); return { id, name, measured: r ? Math.min(100, Math.round((r.n / hours) * 100)) : 0, score: round(r?.score), tvs: round(r?.tvs), casts: round(r?.casts), casting: round(r?.casting), guests: round(r?.guests) }; })
      .sort((a, b) => (a.score ?? -1) - (b.score ?? -1) || a.name.localeCompare(b.name));
    return { ...report, worst: worst.slice(0, 50) };
  });
  /** The last day of a few hotels side by side, for the small charts in a list. */
  app.get("/api/fleet/trends/hotels", read, async (req, reply) => {
    const q = z.object({ ids: z.string().max(4000).transform((v) => v.split(",")).pipe(z.array(hotelId).min(1).max(60)), metric: z.enum(NAMES).default("score") }).safeParse(req.query);
    if (!q.success) return reply.badRequest("Choose up to 60 hotels.");
    const last = Math.floor(Date.now() / HOUR) * HOUR, first = last - 23 * HOUR, own = visibility(req.account!).sql();
    const rows = await db.$queryRaw<{ id: string; t: Date; v: number | null }[]>`SELECT "hotelId" AS id, "hour" AS t, ${col(q.data.metric)}::float8 AS v FROM "FleetSample"
      WHERE "hotelId" IN (${Prisma.join(q.data.ids)}) AND "hotelId" IN (SELECT id FROM "FleetHotel" ${own}) AND "hour">=${new Date(first)}`;
    const out: Record<string, (number | null)[]> = {};
    for (const r of rows) (out[r.id] ??= Array(24).fill(null))[Math.round((+r.t - first) / HOUR)] = round(r.v);
    return out;
  });
}
