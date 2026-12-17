import { visibility } from "./access.js";
import { registerBatches } from "./batches.js";
import { registerTasks, expire } from "./tasks.js";
import { createHash, randomBytes } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireSignedIn } from "../auth.js";
import { hotelId, inventory, report } from "./report.js";

// Omitted means fleet-wide. An explicit empty brand selects unassigned hotels.
const brandName = z.string().max(80).refine(v => !v.includes("\0"))
  .transform(v => v.normalize("NFC").trim().replace(/\s+/g, " ") || null);
const registration = z
  .object({
    id: hotelId,
    name: z.string().trim().min(1).max(100),
    brand: brandName.optional(),
    region: z.string().trim().min(1).max(64),
  })
  .strict();
const search = z
  .object({
    brand: brandName.optional(),
    q: z.string().trim().max(100).default(""),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    filter: z
      .enum([
        "all",
        "rooms",
        "offline",
        "attention",
        "healthy",
        "waiting",
        "revoked",
        "tablets",
        "devices",
        "requests",
        "incident",
        "unknownRecovery",
        "untested",
        "verified",
      ])
      .default("all"),
  })
  .strict();
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const site = (req: FastifyRequest) => (req.params as { id: string }).id;
const columns = {
  id: true,
  name: true,
  region: true,
  brand: true,
  captured: true,
  received: true,
  rooms: true,
  inactive: true,
  tablets: true,
  overdue: true,
  devices: true,
  faults: true,
  unknown: true,
  requests: true,
  managerDown: true,
  issues: true,
  recoveryStatus: true,
} as const;
const lifetime = 180000;
type Row = Prisma.FleetHotelGetPayload<{ select: typeof columns }> & { revoked: boolean };
export function health(row: Pick<Row, "revoked" | "received" | "issues">, now: number) {
  if (row.revoked) return "revoked";
  if (!row.received) return "waiting";
  if (row.received.getTime() < now - lifetime) return "offline";
  return row.issues ? "attention" : "healthy";
}

function guard(write: boolean) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    await requireSignedIn(req, reply);
    if (reply.sent) return;
    const role = req.account?.role;
    if (role !== "ADMINISTRATOR" && (write || role !== "VIEWER")) return reply.forbidden("Fleet access required.");
  };
}

export function registerFleet(app: FastifyInstance, db: PrismaClient) {
  const read = { preHandler: guard(false) },
    manage = { preHandler: guard(true) };
  app.addHook("onRequest", async (_, reply) => {
    reply.header("cache-control", "no-store");
  });
  app.get("/api/fleet/access-options", manage, async () =>
    db.$queryRaw<{ brand: string | null; region: string; count: number }[]>`
      SELECT brand, region, count(*)::int AS count FROM "FleetHotel"
      GROUP BY brand, region ORDER BY brand, region`,
  );
  app.post("/api/fleet/hotels", manage, async (req, reply) => {
    const info = registration.safeParse(req.body);
    if (!info.success) return reply.badRequest("Enter a hotel name, region and a lowercase hotel ID.");
    const key = randomBytes(32).toString("hex");
    const result = await db.fleetHotel.createMany({
      data: [{ ...info.data, keyHash: hash(key) }],
      skipDuplicates: true,
    });
    if (!result.count) return reply.conflict("Hotel ID already registered.");
    return reply.code(201).send({ id: info.data.id, key });
  });
  app.post("/api/fleet/hotels/:id/brand", manage, async (req, reply) => {
    const id = site(req);
    const info = z.object({ brand: brandName }).strict().safeParse(req.body);
    if (!info.success || !hotelId.safeParse(id).success) return reply.badRequest("Invalid hotel or brand.");
    const changed = await db.fleetHotel.updateMany({ where: { id }, data: info.data });
    if (!changed.count) return reply.notFound("Hotel not found.");
    req.log.info({ hotelId: id, actor: req.account!.id, brand: info.data.brand }, "Hotel brand updated");
    return { id, brand: info.data.brand };
  });
  for (const action of ["rotate", "revoke"]) {
    app.post("/api/fleet/hotels/:id/" + action, manage, async (req, reply) => {
      const id = site(req);
      const key = action === "rotate" ? randomBytes(32).toString("hex") : null;
      const changed = await db.$transaction(async (tx) => {
        const updated = await tx.fleetHotel.updateMany({
          where: { id },
          data: { keyHash: key && hash(key), received: null },
        });
        await expire(tx, id, true);
        return updated;
      });
      if (!changed.count) return reply.notFound("Hotel not found.");
      return { id, key };
    });
  }

  // Check the sender before parsing a potentially large hotel inventory.
  async function sender(req: FastifyRequest, reply: FastifyReply) {
    const key = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? "")?.[1];
    if (!key || !hotelId.safeParse(site(req)).success) return reply.unauthorized();
    const found = await db.fleetHotel.findFirst({
      where: { id: site(req), keyHash: hash(key) },
      select: { id: true },
    });
    if (!found) return reply.unauthorized();
  }
  registerTasks(app, db, guard(true), sender);
  registerBatches(app, db, guard(true));
  app.post("/api/fleet/report/:id", { onRequest: sender, bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    const parsed = report.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Invalid inventory.");
    const captured = new Date(parsed.data.captured);
    const received = new Date();
    const age = received.getTime() - captured.getTime();
    if (age < -30000 || age > 120000) return reply.badRequest("Check appliance clock.");
    const id = site(req),
      keyHash = hash(req.headers.authorization!.slice(7));
    const last =
      parsed.data.devices === null
        ? await db.fleetHotel.findFirst({ where: { id, keyHash }, select: { inventory: true } })
        : null;
    const previous = (last?.inventory as ReturnType<typeof inventory>["inventory"] | null)?.devices;
    // Compare the credential and timestamp again at write time to reject
    // delayed reports racing with key rotation or a more recent snapshot.
    const updated = await db.fleetHotel.updateMany({
      where: { id, keyHash, OR: [{ captured: null }, { captured: { lt: captured } }] },
      data: { ...inventory(parsed.data, previous), captured, received },
    });
    if (!updated.count) return reply.conflict("Report expired or superseded.");
    return reply.header("x-fleet-recovery", "1").header("x-fleet-alerts", "1").code(204).send();
  });

  app.get("/api/fleet/hotels", read, async (req, reply) => {
    const query = search.safeParse(req.query);
    if (!query.success) return reply.badRequest("Invalid search.");
    const { q, page, filter, brand } = query.data;
    const access = visibility(req.account!);
    const scope = access.sql(brand);
    const now = Date.now(),
      cutoff = new Date(now - lifetime);
    const active = { keyHash: { not: null }, received: { gte: cutoff } };
    const filters: Record<typeof filter, Prisma.FleetHotelWhereInput> = {
      all: {},
      rooms: { rooms: { gt: 0 } },
      healthy: { ...active, issues: false },
      attention: { ...active, issues: true },
      offline: { keyHash: { not: null }, received: { lt: cutoff } },
      waiting: { keyHash: { not: null }, received: null },
      revoked: { keyHash: null },
      tablets: { ...active, overdue: { gt: 0 } },
      devices: { ...active, OR: [{ faults: { gt: 0 } }, { managerDown: true }] },
      requests: { ...active, requests: { gt: 0 } },
      incident: { ...active, recoveryStatus: "incident" },
      unknownRecovery: { ...active, OR: [{ recoveryStatus: "unknown" }, { recoveryStatus: null }] },
      untested: { ...active, recoveryStatus: "untested" },
      verified: { ...active, recoveryStatus: "verified" },
    };
    const contains = { contains: q.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const };
    const where = {
      ...(brand !== undefined ? { brand } : {}),
      AND: [access.where, filters[filter], q ? { OR: [{ id: contains }, { name: contains }, { region: contains }] } : {}],
    };
    const size = 25;
    const hotels = db.fleetHotel;
    // Compute all global counters from one snapshot and one pass over the scalar
    // columns. Never load inventory JSON to count or paginate the fleet.
    const [[summary], total, rows, brands] = await db.$transaction(
      [
        db.$queryRaw<Record<string, number>[]>`
        SELECT count(*)::int AS hotels,
          count(*) FILTER (WHERE online)::int AS online,
          count(*) FILTER (WHERE online AND issues)::int AS attention,
          count(*) FILTER (WHERE registered AND received IS NOT NULL AND NOT online)::int AS offline,
          count(*) FILTER (WHERE registered AND received IS NULL)::int AS waiting,
          count(*) FILTER (WHERE NOT registered)::int AS revoked,
          count(*) FILTER (WHERE online AND "recoveryStatus"='verified')::int AS verified,
          count(*) FILTER (WHERE online AND "recoveryStatus"='incident')::int AS incident,
          count(*) FILTER (WHERE online AND "recoveryStatus"='untested')::int AS untested,
          count(*) FILTER (WHERE online AND coalesce("recoveryStatus",'unknown')='unknown')::int AS "unknownRecovery",
          coalesce(sum(rooms),0)::float8 AS rooms,coalesce(sum(tablets),0)::float8 AS tablets,
          coalesce(sum(devices),0)::float8 AS devices,
          coalesce(sum(overdue) FILTER (WHERE online),0)::float8 AS overdue,
          coalesce(sum(faults) FILTER (WHERE online),0)::float8 AS faults,
          coalesce(sum(unknown) FILTER (WHERE online),0)::float8 AS unknown,
          coalesce(sum(requests) FILTER (WHERE online),0)::float8 AS requests
        FROM (SELECT "recoveryStatus",rooms,tablets,devices,overdue,faults,unknown,requests,issues,received,
          "keyHash" IS NOT NULL AS registered, "keyHash" IS NOT NULL AND received>=${cutoff} AS online
          FROM "FleetHotel" ${scope}) h`,
        hotels.count({ where }),
        hotels.findMany({
          where,
          select: { ...columns, keyHash: true },
          orderBy: [{ name: "asc" }, { id: "asc" }],
          skip: (page - 1) * size,
          take: size,
        }),
        db.$queryRaw<{ brand: string | null; count: number }[]>`
          SELECT brand, count(*)::int AS count FROM "FleetHotel" ${access.sql()} GROUP BY brand ORDER BY brand`,
      ],
      { isolationLevel: "RepeatableRead" },
    );
    return {
      now,
      page,
      size,
      total,
      summary,
      restricted: access.restricted,
      brands,
      rows: rows.map(({ keyHash, ...row }) => ({
        ...row,
        status: health({ ...row, revoked: keyHash === null }, now),
      })),
    };
  });

  app.get("/api/fleet/hotels/:id", read, async (req, reply) => {
    const hotel = await db.fleetHotel.findFirst({
      where: { id: site(req), ...visibility(req.account!).where },
      select: { ...columns, keyHash: true, inventory: true },
    });
    if (!hotel) return reply.notFound("Hotel not found.");
    const { keyHash, ...row } = hotel;
    if (
      req.account?.role !== "ADMINISTRATOR" &&
      row.inventory &&
      typeof row.inventory === "object" &&
      !Array.isArray(row.inventory)
    )
      delete row.inventory.configuration;
    return { ...row, status: health({ ...row, revoked: keyHash === null }, Date.now()) };
  });
}
