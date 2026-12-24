import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { branch, hotelId, visibility } from "./access.js";
import type { inventory } from "./report.js";

const text = z
  .string()
  .max(100)
  .regex(/^[^\u0000-\u001F]*$/);
const stamp = z.string().datetime();
export const directory = z.strictObject({
  users: z
    .array(
      z.strictObject({
        username: text,
        role: text,
        active: z.boolean(),
        locked: z.boolean(),
        lastLogin: stamp.nullable(),
      }),
    )
    .max(500),
  more: z.boolean(),
  logs: z
    .array(
      z.strictObject({
        actor: text,
        method: text,
        route: z
          .string()
          .max(180)
          .regex(/^\/[\w./:*-]*$/),
        at: stamp,
        status: z.number().int().min(100).max(599),
      }),
    )
    .max(100),
});

// Project fields on the appliance before transmission. Never select password
// material, raw URLs, request payloads, target IDs, display names or guest data.
export async function projectDirectory(db: PrismaClient) {
  const [users, logs] = await Promise.all([
    db.user.findMany({
      select: { username: true, role: true, active: true, lockedUntil: true, lastLoginAt: true },
      orderBy: { username: "asc" },
      take: 501,
    }),
    db.auditEvent.findMany({
      select: { username: true, method: true, route: true, status: true, at: true },
      orderBy: [{ at: "desc" }, { id: "desc" }],
      take: 100,
    }),
  ]);
  return directory.parse({
    more: users.length > 500,
    users: users.slice(0, 500).map((u) => ({
      username: u.username,
      role: u.role,
      active: u.active,
      locked: !!u.lockedUntil && +u.lockedUntil > Date.now(),
      lastLogin: u.lastLoginAt?.toISOString() ?? null,
    })),
    logs: logs.map((e) => ({
      actor: e.status >= 400 && e.route === "/api/auth/login" ? "Unverified" : e.username,
      method: e.method,
      status: e.status,
      at: e.at.toISOString(),
      route: /^\/api\/[\w./:*-]{1,175}$/.test(e.route) ? e.route : "/operation",
    })),
  });
}

const query = z.strictObject({
  ...branch,
  brand: z.string().max(80).optional(),
  kind: z.enum(["servers", "checks", "rooms", "devices", "tablets", "users", "logs", "alerts"]),
  q: z.string().trim().max(100).default(""),
  room: z.string().min(1).max(128).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
type Check = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
export function registerDirectory(app: FastifyInstance, db: PrismaClient, read: Check) {
  const root = "/api/fleet/hotels/portfolio/";
  app.get(root + "tree", { preHandler: read }, async (req) => {
    const access = visibility(req.account!);
    const found = await db.fleetHotel.findMany({
      where: access.where,
      select: { id: true, name: true, region: true, siteGroup: true, brand: true, unitId: true, units: true },
      orderBy: [{ region: "asc" }, { siteGroup: "asc" }, { brand: "asc" }, { name: "asc" }, { id: "asc" }],
    });
    const all = await db.fleetUnit.findMany({ select: { id: true, parentId: true, name: true, kind: true }, orderBy: { name: "asc" } });
    // A limited account learns only the parts it may see and the path down to them.
    const parents = new Map(all.map((u) => [u.id, u.parentId])), known = new Set(found.flatMap((h) => h.units));
    const path = (id: string) => { const ids: string[] = []; for (let at: string | null | undefined = id; at && parents.has(at); at = parents.get(at)) ids.push(at); return ids; };
    const granted = new Set(req.account!.fleetUnits);
    for (const u of all) { const up = path(u.id); if (up.some((id) => granted.has(id))) for (const id of up) known.add(id); }
    const people = req.account!.role === "ADMINISTRATOR" ? await app.users.list() : null;
    const units = all.filter((u) => !access.restricted || known.has(u.id))
      .map((u) => (people ? { ...u, accounts: people.filter((p) => p.fleetUnits.includes(u.id)).length } : u));
    return { rows: found.map(({ units: _, ...h }) => h), units, staff: req.account!.role !== "VIEWER" };
  });
  // The part of the tree below one site. Counts only: room records come from resources.
  app.get(root + "rooms", { preHandler: read }, async (req, reply) => {
    const site = hotelId.safeParse((req.query as { site?: unknown }).site);
    if (!site.success) return reply.badRequest("Choose a site.");
    const row = await db.fleetHotel.findFirst({
      where: { AND: [visibility(req.account!).where, { id: site.data }] },
      select: { keyHash: true, received: true, inventory: true },
    });
    if (!row) return reply.notFound("Hotel not found.");
    const inv = row.inventory as ReturnType<typeof inventory>["inventory"] | null;
    const tally = new Map<string | null, { devices: number; faults: number }>();
    for (const d of [...(inv?.devices ?? []), ...(inv?.controls ?? [])]) {
      const t = tally.get(d.room) ?? { devices: 0, faults: 0 };
      t.devices++;
      if (["offline", "degraded", "unavailable"].includes(d.status)) t.faults++;
      tally.set(d.room, t);
    }
    const none = { devices: 0, faults: 0 };
    const rooms = (inv?.rooms ?? []).map((r) => ({ number: r.number, tablet: r.status, ...(tally.get(r.number) ?? none) }));
    // A device can name a room the hotel has not created. Show it rather than lose it.
    for (const [number, t] of tally) if (number && !rooms.some((r) => r.number === number)) rooms.push({ number, tablet: "unassigned", ...t });
    return { live: !!row.keyHash && !!row.received && Date.now() - +row.received <= 180_000, setup: inv?.setup ?? null, unplaced: tally.get(null)?.devices ?? 0, rooms };
  });
  app.get(root + "resources", { preHandler: read }, async (req, reply) => {
    const parsed = query.safeParse(req.query);
    if (!parsed.success) return reply.badRequest("Invalid directory filter.");
    const { kind, page, q, brand, room } = parsed.data;
    const sensitive = kind === "users" || kind === "logs";
    if (sensitive && req.account!.role === "VIEWER") return reply.forbidden();
    const scope = visibility(req.account!, parsed.data).sql(brand === "" ? null : brand);
    const items = {
      servers: Prisma.sql`jsonb_build_array(jsonb_build_object('host',"healthReport"->'quality'->'host',
         'score',"healthScore",'issues',issues,'simulated',"healthSimulated"))`,
      checks: Prisma.sql`CASE WHEN jsonb_typeof("healthWindow")='array' THEN "healthWindow" END`,
      rooms: Prisma.sql`inventory->'rooms'`,
      devices: Prisma.sql`coalesce(inventory->'devices','[]'::jsonb) || coalesce(inventory->'controls','[]'::jsonb)`,
      tablets: Prisma.sql`jsonb_path_query_array(inventory,'$.rooms[*] ? (@.tablet != null)')`,
      alerts: Prisma.sql`inventory->'alerts'`,
      users: Prisma.sql`directory->'users'`,
      logs: Prisma.sql`directory->'logs'`,
    }[kind];
    // Filter hotels before expanding their snapshots. Keep configuration,
    // Wi-Fi plans and authorization keys out of the projection.
    const order =
      kind === "checks"
        ? Prisma.sql`(item->>'at')::bigint DESC,`
        : kind === "logs"
          ? Prisma.sql`item->>'at' DESC,`
          : Prisma.empty;
    const place = room ? Prisma.sql`AND coalesce(item->>'room',item->>'number')=${room}` : Prisma.empty;
    const gate = sensitive ? Prisma.sql`AND registered` : Prisma.empty;
    const limit = 50;
    const rows = await db.$queryRaw<unknown[]>`
      SELECT id,name,region,"siteGroup",brand,received,registered,item
      FROM (SELECT id,name,region,"siteGroup",brand,received,"keyHash" IS NOT NULL AS registered,
        ${items} AS records FROM "FleetHotel" ${scope}) h
      CROSS JOIN LATERAL jsonb_array_elements(records) WITH ORDINALITY AS details(item,n)
      WHERE (${q}='' OR strpos(lower(concat_ws(' ',name,id,region,brand,"siteGroup",item::text)),lower(${q}))>0) ${place} ${gate}
      ORDER BY ${order} id,n LIMIT ${limit + 1} OFFSET ${(page - 1) * limit}`;
    const batch = { rows: rows.slice(0, limit), next: rows.length > limit, now: Date.now() };
    if (!sensitive) return batch;
    const [coverage] = await db.$queryRaw<{ total: number; reporting: number; truncated: number }[]>`
      SELECT count(*)::int AS total, count(directory)::int AS reporting,
        count(*) FILTER(WHERE directory->>'more'='true')::int AS truncated
      FROM (SELECT directory,"keyHash" IS NOT NULL AS registered FROM "FleetHotel" ${scope}) h
      WHERE registered`;
    return { ...batch, coverage };
  });
}
