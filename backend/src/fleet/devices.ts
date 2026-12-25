import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { branch, visibility } from "./access.js";

const text = z.string().max(80).default("");
const search = z.strictObject({
  ...branch,
  q: text, model: text, firmware: text,
  kind: z.enum(["all", "tv", "cast-dongle", "stb"]).default("all"),
  status: z.enum(["all", "online", "degraded", "offline", "unknown"]).default("all"),
  /** Devices on another version than the one chosen for their model. */
  off: z.literal("1").optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
const PAGE = 50;
const target = z.strictObject({ model: z.string().trim().min(1).max(161), version: z.string().trim().min(1).max(80).nullable() });

/** Every TV, Chromecast and box of every hotel the account may see, and which models and versions they run. */
export function registerDevices(app: FastifyInstance, db: PrismaClient, read: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>, manage: typeof read) {
  app.get("/api/fleet/devices", { preHandler: read }, async (req, reply) => {
    const parsed = search.safeParse(req.query);
    if (!parsed.success) return reply.badRequest("Check the filters.");
    const { q, model, firmware, kind, status, page, off, ...place } = parsed.data;
    // A hotel that stopped reporting can't vouch for its devices, so their last state becomes unknown.
    const all = Prisma.sql`WITH d AS MATERIALIZED (SELECT r.*, t.version AS target, coalesce(r.firmware<>'' AND r.firmware<>t.version, false) AS off FROM (
      SELECT h.id, h.name, h.received, d->>'room' AS room, d->>'kind' AS kind, coalesce(d->>'brand','') AS brand,
        coalesce(d->>'model','') AS model, coalesce(d->>'firmware','') AS firmware, d->>'seen' AS seen,
        CASE WHEN h.received > now() AT TIME ZONE 'utc' - interval '3 minutes' THEN d->>'status' ELSE 'unknown' END AS status
      FROM (SELECT id, name, received, inventory->'devices' AS devices FROM "FleetHotel" ${visibility(req.account!, place).sql()}) h
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(h.devices)='array' THEN h.devices ELSE '[]'::jsonb END) d
      WHERE (${kind}='all' OR d->>'kind'=${kind})
        AND (${q}='' OR strpos(lower(concat_ws(' ', h.name, h.id, d->>'room', d->>'brand', d->>'model', d->>'firmware')), lower(${q}))>0)) r LEFT JOIN "FleetFirmware" t ON t.model=concat_ws(' ', nullif(r.brand,''), r.model))`;
    const picked = Prisma.sql`(${status}='all' OR status=${status}) AND (${model}='' OR concat_ws(' ', nullif(brand,''), model)=${model}) AND (${firmware}='' OR firmware=${firmware}) AND (${off === "1"}=false OR off)`;
    // One statement, so a fleet's devices are unpacked once and every number agrees.
    const [{ rows, models, off: behind, counts }] = await db.$queryRaw<{ rows: object[]; models: object[]; off: number; counts: { status: string; devices: number; picked: number }[] }[]>`${all} SELECT
      (SELECT coalesce(jsonb_agg(r), '[]') FROM (SELECT id, name, room, kind, brand, model, firmware, target, off, status, seen, received AT TIME ZONE 'utc' AS received FROM d WHERE ${picked}
        ORDER BY CASE status WHEN 'offline' THEN 0 WHEN 'degraded' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END, id, room LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}) r) AS rows,
      (SELECT coalesce(jsonb_agg(m), '[]') FROM (SELECT concat_ws(' ', nullif(brand,''), model) AS model, firmware, count(*)::int AS devices, count(DISTINCT id)::int AS hotels,
        count(*) FILTER (WHERE status IN ('offline','degraded'))::int AS faults, max(target) AS target FROM d WHERE model<>'' GROUP BY 1, 2 ORDER BY 3 DESC, 1, 2 LIMIT 100) m) AS models,
      (SELECT count(*)::int FROM d WHERE off) AS off,
      (SELECT coalesce(jsonb_agg(c), '[]') FROM (SELECT status, count(*)::int AS devices, count(*) FILTER (WHERE ${picked})::int AS picked FROM d GROUP BY 1) c) AS counts`;
    return { rows, models, off: behind, counts: Object.fromEntries(counts.map((c) => [c.status, c.devices])), total: counts.reduce((n, c) => n + c.picked, 0), size: PAGE };
  });
  app.put("/api/fleet/firmware", { preHandler: manage }, async (req, reply) => {
    const body = target.safeParse(req.body);
    if (!body.success) return reply.badRequest("Choose a model and a version.");
    const { model, version } = body.data, by = { version: version ?? "", updatedBy: req.account!.username, updatedAt: new Date() };
    if (version) await db.fleetFirmware.upsert({ where: { model }, create: { model, ...by }, update: by });
    else await db.fleetFirmware.deleteMany({ where: { model } });
    return { model, version };
  });
}
