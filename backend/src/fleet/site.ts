import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireSignedIn } from "../auth.js";
import { SITE_RIGHTS } from "../permissions.js";
import type { UserRecord } from "../users.js";
import { hotelId } from "./report.js";
import { health } from "./routes.js";

/** What this account may do at this hotel: its own rights, limited by what the hotel allows. */
export const effectiveRights = (user: Pick<UserRecord, "siteRights">, hotel: { staffRights: string[] }) =>
  SITE_RIGHTS.filter((r) => user.siteRights.includes(r) && hotel.staffRights.includes(r));

async function siteStaff(req: FastifyRequest, reply: FastifyReply) {
  await requireSignedIn(req, reply);
  if (reply.sent) return;
  if (req.account?.role !== "SITE_STAFF") return reply.forbidden("Site access required.");
}

const select = {
  id: true, name: true, region: true, brand: true, received: true, captured: true, issues: true, keyHash: true, staffRights: true,
  rooms: true, tablets: true, devices: true, managerDown: true,
} as const;

/**
 * Hub routes for hotel staff. Every query is limited to the account's own hotels; any other hotel
 * answers 404, the same as one that doesn't exist. Fleet-wide routes stay closed to this role.
 */
export function registerSite(app: FastifyInstance, db: PrismaClient) {
  const staff = { preHandler: siteStaff };
  const status = (row: { keyHash: string | null; received: Date | null; issues: boolean }) =>
    health({ ...row, revoked: row.keyHash === null }, Date.now());

  app.get("/api/site/hotels", staff, async (req) => {
    const me = req.account!;
    const rows = await db.fleetHotel.findMany({ where: { id: { in: me.fleetHotels } }, select, orderBy: { name: "asc" } });
    return rows.map(({ keyHash, staffRights, ...row }) => ({
      ...row,
      status: status({ ...row, keyHash }),
      rights: effectiveRights(me, { staffRights }),
    }));
  });

  app.get("/api/site/hotels/:id", staff, async (req, reply) => {
    const me = req.account!;
    const id = (req.params as { id: string }).id;
    if (!hotelId.safeParse(id).success || !me.fleetHotels.includes(id)) return reply.notFound("Hotel not found.");
    const hotel = await db.fleetHotel.findUnique({ where: { id }, select: { ...select, inventory: true } });
    if (!hotel) return reply.notFound("Hotel not found.");
    const { keyHash, staffRights, inventory, ...row } = hotel;
    const rights = effectiveRights(me, { staffRights });
    if (!rights.includes("site.devices.view")) return reply.forbidden("Your access to this hotel doesn't include devices.");
    // Only rooms and equipment. Configuration, recovery and alert details stay with central operations.
    const inv = inventory && typeof inventory === "object" && !Array.isArray(inventory) ? (inventory as Record<string, unknown>) : null;
    return {
      ...row,
      status: status({ ...row, keyHash }),
      rights,
      inventory: inv ? { rooms: inv.rooms ?? [], devices: inv.devices ?? [], controls: inv.controls ?? [] } : null,
    };
  });
}
