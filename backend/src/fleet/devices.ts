import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { InventoryCache } from "./inventory-cache.js";
import { branch, visibility } from "./access.js";

const text = z.string().max(80).default("");
const search = z.strictObject({
  ...branch,
  q: text, model: text, firmware: text,
  kind: z.enum(["all", "tv", "cast-dongle", "stb"]).default("all"),
  status: z.enum(["all", "online", "degraded", "offline", "unknown"]).default("all"),
  policy: z.enum(["all", "aligned", "drift", "unassigned", "missing", "unverified"]).default("all"),
  /** Devices on another version than the one chosen for their model. */
  off: z.literal("1").optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
const PAGE = 50;
const label = z.string().trim().min(1).regex(/^[^\u0000-\u001f\u007f]+$/);
const target = z.strictObject({ model: label.max(161), version: label.max(80).nullable() });

/** Every TV, Chromecast and box of every hotel the account may see, and which models and versions they run. */
export function registerDevices(app: FastifyInstance, db: PrismaClient, read: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>, manage: typeof read, cache?: InventoryCache) {
  app.get("/api/fleet/devices", { preHandler: read }, async (req, reply) => {
    const parsed = search.safeParse(req.query);
    if (!parsed.success) return reply.badRequest("Check the filters.");
    const { q, model, firmware, kind, status, page, off, policy, ...place } = parsed.data;
    const access = visibility(req.account!, place);
    const scope = access.sql();
    const load = async () => {
      // A hotel that stopped reporting can't vouch for its devices, so their last state becomes unknown.
      const all = Prisma.sql`WITH d AS MATERIALIZED (SELECT r.*, t.version AS target, coalesce(r.firmware<>'' AND r.firmware<>t.version, false) AS off,
          CASE WHEN NOT verified OR r.status='unknown' THEN 'unverified'
            WHEN r.model='' OR r.firmware='' THEN 'missing'
            WHEN t.version IS NULL THEN 'unassigned'
            WHEN t.version<>r.firmware THEN 'drift' ELSE 'aligned' END AS policy FROM (
        SELECT h.id, h.name, h.received, h.reason, h.reason IS NULL AS verified, d->>'id' AS endpoint,
          d->>'checked' AS checked, d->>'platform' AS platform, d->>'room' AS room, d->>'kind' AS kind, coalesce(d->>'brand','') AS brand,
          coalesce(d->>'model','') AS model, coalesce(d->>'firmware','') AS firmware, d->>'seen' AS seen,
          CASE WHEN h.reason IS NULL THEN d->>'status' ELSE 'unknown' END AS status
        FROM (SELECT id, name, received, inventory->'devices' AS devices,
          CASE WHEN "keyHash" IS NULL THEN 'revoked'
            WHEN received IS NULL OR received <= now() AT TIME ZONE 'utc' - interval '3 minutes' THEN 'stale'
            WHEN "managerDown" THEN 'manager' END AS reason FROM "FleetHotel" ${scope}) h
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(h.devices)='array' THEN h.devices ELSE '[]'::jsonb END) d
        WHERE (${kind}='all' OR d->>'kind'=${kind})
          AND (${q}='' OR strpos(lower(concat_ws(' ', h.name, h.id, d->>'id', d->>'room', d->>'brand', d->>'model', d->>'firmware')), lower(${q}))>0)) r LEFT JOIN "FleetFirmware" t ON t.model=concat_ws(' ', nullif(r.brand,''), r.model))`;
      const subset = Prisma.sql`(${model}='' OR concat_ws(' ', nullif(brand,''), model)=${model}) AND (${firmware}='' OR firmware=${firmware}) AND (${off === "1"}=false OR off) AND (${policy}='all' OR policy=${policy})`;
      const picked = Prisma.sql`${subset} AND (${status}='all' OR status=${status})`;
      // One statement, so a fleet's devices are unpacked once and every number agrees.
      const [{ rows, models, off: behind, counts, coverage, sampled }] = await db.$queryRaw<{ coverage: Record<string, number>; sampled: Date; rows: object[]; models: object[]; off: number; counts: { status: string; devices: number; picked: number }[] }[]>`${all} SELECT
        (SELECT coalesce(jsonb_agg(r), '[]') FROM (SELECT id, name, room, kind, brand, model, firmware, target, off, policy, reason, endpoint, platform, checked, status, seen, received AT TIME ZONE 'utc' AS received FROM d WHERE ${picked}
          ORDER BY CASE status WHEN 'offline' THEN 0 WHEN 'degraded' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END, id, room, endpoint LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}) r) AS rows,
        (SELECT coalesce(jsonb_agg(m), '[]') FROM (SELECT concat_ws(' ', nullif(brand,''), model) AS model, firmware, count(*)::int AS devices, count(DISTINCT id)::int AS hotels,
          count(*) FILTER (WHERE status IN ('offline','degraded'))::int AS faults, max(target) AS target FROM d WHERE model<>'' GROUP BY 1, 2 ORDER BY 3 DESC, 1, 2 LIMIT 100) m) AS models,
        (SELECT count(*)::int FROM d WHERE off) AS off,
        now() AS sampled,
        (SELECT coalesce(jsonb_object_agg(policy, n), '{}') FROM (SELECT policy, count(*)::int AS n FROM d GROUP BY policy) c) AS coverage,
        (SELECT coalesce(jsonb_agg(c), '[]') FROM (SELECT status, count(*) FILTER (WHERE ${subset})::int AS devices, count(*) FILTER (WHERE ${picked})::int AS picked FROM d GROUP BY 1) c) AS counts`;
      return { rows, models, sampled: sampled.toISOString(), coverage, off: behind, counts: Object.fromEntries(counts.map((c) => [c.status, c.devices])), total: counts.reduce((n, c) => n + c.picked, 0), size: PAGE };
    };
    // A filter alone is never authorization. Re-evaluate actual membership,
    // revocation, stale reports, manager outages and policy edits on every
    // request, without decompressing any room inventory on a hit.
    if (!cache?.available || req.headers["cache-control"] === "no-cache") return load();
    const [version] = await db.$queryRaw<{ sites: string; targets: string }[]>`
      SELECT (SELECT encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_array(
        id, name, "accessRevision", "keyHash" IS NOT NULL, "managerDown", devices, faults, unknown,
        received > now() AT TIME ZONE 'utc' - interval '3 minutes') ORDER BY id)::text, '[]'), 'utf8')), 'hex')
        FROM "FleetHotel" ${scope}) AS sites,
        (SELECT encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_array(model, version, "updatedAt")
          ORDER BY model)::text, '[]'), 'utf8')), 'hex') FROM "FleetFirmware") AS targets`;
    return cache.read([parsed.data, access.where, version], load);
  });
  app.put("/api/fleet/firmware", { preHandler: manage }, async (req, reply) => {
    const body = target.safeParse(req.body);
    if (!body.success) return reply.badRequest("Choose a model and a version.");
    const { model, version } = body.data, by = { version: version ?? "", updatedBy: req.account!.username, updatedAt: new Date() };
    req.auditTarget = "Firmware target · " + model + " · " + (version ?? "cleared");
    if (version) await db.fleetFirmware.upsert({ where: { model }, create: { model, ...by }, update: by });
    else await db.fleetFirmware.deleteMany({ where: { model } });
    return { model, version };
  });
}
