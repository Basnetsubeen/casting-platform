import type { Prisma, PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireSignedIn } from "../auth.js";
import { SITE_RIGHTS } from "../permissions.js";
import type { UserRecord } from "../users.js";
import { hotelId } from "./report.js";
import { health } from "./routes.js";
import { z } from "zod";
import { actionLabel, dropImage, holdImage, mayRun, siteAction, takeResult } from "./site-actions.js";
import { expire } from "./tasks.js";

const send = z.object({ id: z.guid(), request: siteAction }).strict();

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

  // One relayed action. Same queue, expiry and one-at-a-time rule as central operations' actions.
  app.post("/api/site/hotels/:id/actions", { ...staff, bodyLimit: 6 * 1024 * 1024 }, async (req, reply) => {
    const me = req.account!;
    const hotelId = (req.params as { id: string }).id;
    if (!ownHotel(hotelId, me)) return reply.notFound("Hotel not found.");
    const parsed = send.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(parsed.error.issues[0].message);
    const { id, request } = parsed.data;
    // The image itself stays in hub memory until the hotel collects it; the task row keeps the rest.
    const stored = "dataBase64" in request ? { ...request, dataBase64: "" } : request;
    if ("dataBase64" in request) holdImage(id, request.dataBase64);
    const problem = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "FleetHotel" WHERE id=${hotelId} FOR UPDATE`;
      const hotel = await tx.fleetHotel.findUnique({ where: { id: hotelId } });
      if (!hotel) return 404;
      if (hotel.supportHeldAt) return "Remote support suspended by security policy.";
      if (!mayRun(effectiveRights(me, hotel), request.action)) return "Your access to this hotel doesn't include this.";
      if (!hotel.keyHash || !hotel.received || Date.now() - hotel.received.getTime() > 180000) return "The hotel isn't reporting right now.";
      const inv = hotel.inventory as { configuration?: unknown } | null;
      if (!inv?.configuration) return "Actions from the hub are turned off at this hotel.";
      await expire(tx, hotelId);
      if (request.action === "device.restart") {
        const wait = await restartWait(tx, hotelId, request.device);
        if (wait) return wait;
      }
      const queued = await tx.fleetTask.createMany({
        data: [{
          id, hotelId, actorId: me.id, actor: me.username, kind: "site", target: actionLabel[request.action],
          payload: { kind: "site", request: stored }, slot: hotelId, state: "queued", expires: new Date(Date.now() + 90000),
        }],
        skipDuplicates: true,
      });
      return queued.count ? null : "Another change is in progress at this hotel. Try again in a moment.";
    });
    if (problem) dropImage(id);
    if (problem === 404) return reply.notFound("Hotel not found.");
    if (problem === "Your access to this hotel doesn't include this.") return reply.forbidden(problem);
    if (problem) return reply.conflict(problem);
    return reply.code(202).send({ id });
  });

  // Progress of one of this account's actions, with what the hotel returned for a read.
  app.get("/api/site/hotels/:id/actions/:task", staff, async (req, reply) => {
    const me = req.account!;
    const { id: hotelId, task } = req.params as { id: string; task: string };
    if (!ownHotel(hotelId, me) || !z.guid().safeParse(task).success) return reply.notFound("Action not found.");
    const open = await db.fleetTask.findUnique({ where: { slot: hotelId }, select: { expires: true } });
    if (open && open.expires <= new Date()) await expire(db, hotelId);
    const row = await db.fleetTask.findFirst({
      where: { id: task, hotelId, actorId: me.id, kind: "site" },
      select: { state: true, outcome: true },
    });
    if (!row) return reply.notFound("Action not found.");
    const data = row.state === "completed" ? takeResult(task, me.id) : undefined;
    return { ...row, ...(data !== undefined ? { data } : {}) };
  });
}

const COOLDOWN = 10, HOURLY = 20;
/** Restarts interrupt a guest, so after one that may have worked each device waits ten minutes and each hotel has an hourly limit. */
async function restartWait(tx: Prisma.TransactionClient, hotelId: string, device: string) {
  const now = Date.now();
  const recent = await tx.fleetTask.findMany({
    where: { hotelId, kind: "site", target: actionLabel["device.restart"], state: { notIn: ["cancelled", "failed"] }, created: { gt: new Date(now - 3_600_000) } },
    select: { created: true, payload: true }, orderBy: { created: "desc" }, take: HOURLY,
  });
  const last = recent.find((t) => (t.payload as { request?: { device?: string } }).request?.device === device);
  const minutes = last ? Math.floor((now - last.created.getTime()) / 60_000) : COOLDOWN;
  const plural = (n: number) => (n === 1 ? "1 minute" : n + " minutes");
  if (minutes < COOLDOWN)
    return `This device was restarted ${minutes ? plural(minutes) + " ago" : "just now"}. Wait ${COOLDOWN - minutes} more ${COOLDOWN - minutes === 1 ? "minute" : "minutes"}, then check it again.`;
  return recent.length >= HOURLY ? `This hotel has reached ${HOURLY} restarts in an hour. Call central operations if many devices are down.` : null;
}

const ownHotel = (id: string, me: { fleetHotels: string[] }) => hotelId.safeParse(id).success && me.fleetHotels.includes(id);
