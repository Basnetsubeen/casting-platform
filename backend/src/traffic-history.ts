import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { neighbours } from "./rating.js";
import { zodMessage } from "./zod-message.js";

const HOUR = 3_600_000, DAY = 24 * HOUR, KEEP = 90 * DAY, word = z.string().max(64).regex(/^[^\s\p{Cc}]*$/u), n = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const answer = z.object({ rows: z.array(z.tuple([n, word, word, z.string().regex(/^([A-Z]{2})?$/), z.union([z.ipv4(), z.literal("")]), n, n, z.number().int().min(0).max(2_147_483_647)])).max(50_000) });
const RANGES = { "24h": [DAY, HOUR], "7d": [7 * DAY, 3 * HOUR], "30d": [30 * DAY, 12 * HOUR], "90d": [90 * DAY, DAY] } as const;
const USED_DAYS = 30;
const SIDES = ["app", "device", "country", "network"] as const;
const query = z.strictObject({ range: z.enum(["24h", "7d", "30d", "90d"]).default("24h"), app: z.string().max(64).optional(), device: z.string().max(64).optional(), country: z.string().max(2).optional(), network: z.string().max(64).optional() });

/** Collects the hours the gateway counted, and answers who used what, where to, and when. */
export function registerTrafficHistory(app: FastifyInstance, db: PrismaClient, security: (path: string) => Promise<unknown>, tables: () => Promise<unknown>, clock = Date.now) {
  async function round() {
    const now = clock(), last = (await db.trafficHour.findFirst({ orderBy: { hour: "desc" }, select: { hour: true } }))?.hour;
    const { rows } = answer.parse(await security("/traffic/hours?after=" + (last ? +last : 0)));
    if (rows.length) {
      const heard = await tables().then((v) => neighbours.parse(v).neighbours).catch(() => []), known = new Map((await db.knownDevice.findMany({ select: { mac: true, name: true } })).map((d) => [d.mac, d.name]));
      const names = new Map(heard.map((h) => [h.address, known.get(h.mac.toLowerCase())]));
      // The newest hour still grows, so it is replaced and never added to.
      await db.$transaction([
        db.trafficHour.deleteMany({ where: { hour: { in: [...new Set(rows.map((r) => r[0]))].map((t) => new Date(t)) } } }),
        db.trafficHour.createMany({ data: rows.map(([hour, network, name, country, device, down, up, connections]) => ({ hour: new Date(hour), network, app: name, country, device, name: names.get(device) ?? null, down, up, connections })), skipDuplicates: true }),
      ]);
    }
    await db.trafficHour.deleteMany({ where: { hour: { lt: new Date(now - KEEP) } } });
  }
  let busy: Promise<void> | null = null, timer: NodeJS.Timeout | undefined;
  const run = () => (busy ??= round().catch((error) => app.log.debug({ error }, "the traffic history could not be collected")).finally(() => { busy = null; }));

  app.get("/api/security/explore", { preHandler: requirePermission("network.manage") }, async (req, reply) => {
    const q = query.safeParse(req.query);
    if (!q.success) return reply.badRequest(zodMessage(q.error));
    const [length, step] = RANGES[q.data.range], end = Math.floor(clock() / step) * step + step, start = end - length;
    const only = Prisma.join([Prisma.sql`"hour">=${new Date(start)} AND "hour"<${new Date(end)}`, ...SIDES.flatMap((s) => (q.data[s] === undefined ? [] : [Prisma.sql`${Prisma.raw(`"${s}"`)}=${q.data[s]}`]))], " AND ");
    const sums = Prisma.sql`sum("down")::float8 AS down, sum("up")::float8 AS up, sum("connections")::float8 AS connections`;
    type Sum = { down: number | null; up: number | null; connections: number | null };
    const [[all], times, ...sides] = await Promise.all([
      db.$queryRaw<Sum[]>`SELECT ${sums} FROM "TrafficHour" WHERE ${only}`,
      db.$queryRaw<(Sum & { t: Date })[]>`SELECT date_bin(${step + " milliseconds"}::interval, "hour", ${new Date(start)}::timestamp) AS t, ${sums} FROM "TrafficHour" WHERE ${only} GROUP BY 1`,
      ...SIDES.map((s) => { const col = Prisma.raw(`"${s}"`); return db.$queryRaw<(Sum & { key: string; name: string | null })[]>`SELECT ${col} AS key, ${s === "device" ? Prisma.sql`(array_agg("name" ORDER BY "hour" DESC) FILTER (WHERE "name" IS NOT NULL))[1]` : Prisma.sql`NULL`} AS name, ${sums} FROM "TrafficHour" WHERE ${only} ${s === "device" ? Prisma.sql`AND "device"<>''` : Prisma.empty} GROUP BY 1 ORDER BY sum("down"+"up") DESC, 1 LIMIT 100`; }),
    ]);
    const found = new Map(times.map((t) => [+t.t, t])), at = Array.from({ length: Math.round(length / step) }, (_, i) => start + i * step).filter((t) => t <= clock());
    return reply.header("Cache-Control", "no-store").send({ range: q.data.range, step, total: { down: all.down ?? 0, up: all.up ?? 0, connections: all.connections ?? 0 },
      series: { times: at, down: at.map((t) => found.get(t)?.down ?? null), up: at.map((t) => found.get(t)?.up ?? null) }, ...Object.fromEntries(SIDES.map((s, i) => [s, sides[i].map(({ name, ...x }) => (name ? { ...x, name } : x))])) });
  });
  // What a network used lately, so staff can block the apps it never does.
  app.get("/api/security/used-apps", { preHandler: requirePermission("network.manage") }, async (req, reply) => {
    const q = z.strictObject({ network: z.string().min(1).max(64), v: z.string().optional() }).safeParse(req.query);
    if (!q.success) return reply.badRequest(zodMessage(q.error));
    const since = new Date(clock() - USED_DAYS * DAY), { network } = q.data;
    const [days, apps] = await Promise.all([
      db.$queryRaw<{ n: number }[]>`SELECT count(DISTINCT date_trunc('day', "hour"))::int AS n FROM "TrafficHour" WHERE "network"=${network} AND "hour">=${since}`,
      db.trafficHour.groupBy({ by: ["app"], where: { network, hour: { gte: since } } })]);
    return reply.header("Cache-Control", "no-store").send({ days: days[0].n, of: USED_DAYS, apps: apps.map((a) => a.app).sort() });
  });
  app.addHook("onClose", async () => { clearInterval(timer); await busy; });
  return { run, start: () => { void run(); timer = setInterval(() => void run(), 5 * 60_000); timer.unref(); } };
}
