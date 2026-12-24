import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { METRICS, valuesOf } from "../trends.js";
import { branch, hotelId, visibility } from "./access.js";

const HOUR = 3_600_000, KEEP = 62 * 24 * HOUR;
/** A hotel's newest five-minute reading: counts and speeds only. */
export const usage = z.strictObject({ at: z.number().int().positive(), values: z.partialRecord(z.enum(METRICS), z.number().min(0).max(1e9).nullable()) });
export type Usage = z.infer<typeof usage>;

/** The hub's own two come first, so the hotel's list can grow at its end. */
const NAMES = ["score", "delay", ...METRICS] as const;
type Name = (typeof NAMES)[number];
/** How to combine hotels: a total, except where a total means nothing. */
const MEAN = new Set<Name>(["score", "delay"]);
const RANGES = { "24h": [24, 1], "7d": [168, 1], "30d": [720, 3], "60d": [1440, 6] } as const;
const col = (n: Name) => Prisma.raw(`"values"[${NAMES.indexOf(n) + 1}]`);

/** One row an hour, holding the newest reading in it. A report that brings nothing new writes nothing. */
export async function saveUsage(tx: Prisma.TransactionClient, id: string, u: Usage, hub: { score: number | null; delay: number | null }, simulated: boolean) {
  await tx.$executeRaw`INSERT INTO "FleetSample" AS s ("hotelId","hour","at","simulated","values")
    VALUES (${id},${new Date(Math.floor(u.at / HOUR) * HOUR)},${new Date(u.at)},${simulated},${valuesOf(NAMES, { ...u.values, ...hub })})
    ON CONFLICT ("hotelId","hour") DO UPDATE SET "at"=excluded."at","simulated"=excluded."simulated","values"=excluded."values" WHERE excluded."at">s."at"`;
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
