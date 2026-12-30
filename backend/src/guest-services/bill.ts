import type { PrismaClient, Room, RoomCheckOut } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AttemptLimiter } from "../attempt-limiter.js";
import { requirePermission } from "../auth.js";
import { fromGuestWifi } from "../guest-network.js";
import type { BillResult, CheckOutResult } from "../pms/client.js";
import { billOnTv } from "../pms/settings.js";
import { occupied } from "./occupied.js";
import { roomTvFor } from "./token.js";

/** The PMS answers within a minute, and finishes a check-out within two. Longer means someone should look. */
const ANSWER_MS = 90_000, FINISH_MS = 3 * 60_000;
const RUNNING = ["ASKED", "ACCEPTED", "UNSURE"];
export type CheckOutState = "asked" | "started" | "done" | "refused" | "unsent" | "unsure" | "late";

/** The guest has left when the room has another stay: only a check-out event from the PMS does that. */
export function checkOutState(c: Pick<RoomCheckOut, "state" | "askedAt" | "stayId">, currentStay: string, now: Date): CheckOutState {
  if (c.stayId !== currentStay) return "done";
  const age = now.getTime() - c.askedAt.getTime();
  if (c.state === "ASKED") return age > ANSWER_MS ? "unsure" : "asked";
  if (c.state === "ACCEPTED") return age > FINISH_MS ? "late" : "started";
  return c.state.toLowerCase() as CheckOutState;
}

/** The PMS refuses early check-outs too. This keeps the button off the screen until the last day. */
export const leavesToday = (r: Pick<Room, "guestDeparture">, now: Date) => !r.guestDeparture || r.guestDeparture < new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);

const REFUSED = {
  balance: "Your bill has changed. Please look at it again, then check out.",
  date: "Check-out opens on your last day.",
  unpaid: "There is still something to pay. Please pay at reception to check out.",
  other: "Reception needs to finish your check-out. Please call or visit them.",
};
const SAY: Record<Exclude<CheckOutState, "refused" | "done">, string> = {
  asked: "Your check-out has started. It takes up to two minutes.",
  started: "Your check-out has started. It takes up to two minutes.",
  unsent: "The hotel system isn’t answering. Try again in a minute, or go to reception.",
  unsure: "We couldn’t confirm your check-out. Please ask reception before you leave.",
  late: "Your check-out isn’t finished yet. Please ask reception before you leave.",
};

/** What the room's TV needs to know: whether the bill can be opened, and how a check-out is going. */
export async function billState(app: FastifyInstance, db: PrismaClient, room: Room, now: Date) {
  const mode = room.reservationId ? billOnTv(await app.pmsStore.settings()) : "off";
  if (mode === "off") return { bill: "off" as const, checkOut: null };
  const last = await db.roomCheckOut.findFirst({ where: { roomId: room.id, stayId: room.stayId }, orderBy: { askedAt: "desc" } });
  const state = last && checkOutState(last, room.stayId, now);
  return { bill: mode, checkOut: state && state !== "done" ? { state, text: state === "refused" ? last.message ?? REFUSED.other : SAY[state] } : null };
}

export function registerBill(app: FastifyInstance, db: PrismaClient, currency: () => Promise<string>) {
  const asks = new AttemptLimiter(10, 60_000);
  const desk = { preHandler: requirePermission("guests.manage") };

  app.get("/api/tv/room/bill", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    const found = await roomTvFor(db, req);
    if (!found) return reply.unauthorized("Set up this TV.");
    const { room, tv } = found;
    if (!occupied(room)) return reply.forbidden("Guest services open when you check in.");
    const mode = billOnTv(await app.pmsStore.settings());
    if (mode === "off" || !room.reservationId) return reply.notFound("Please ask reception for your bill.");
    if (asks.blocked(tv.id)) return reply.tooManyRequests("Please wait before trying again.");
    asks.fail(tv.id);
    const bill: BillResult = await app.pmsClient.bill({ room: room.roomNumber, reservationId: room.reservationId }).catch(() => ({ result: "unsent" as const }));
    if (bill.result !== "ok") {
      app.log.warn(`Bill for room ${room.roomNumber} not shown: ${bill.message ?? "no answer from the PMS service"}`);
      return reply.serviceUnavailable(bill.result === "refused" ? "Your bill can’t be shown here. Please ask reception." : "The hotel system isn’t answering. Try again in a minute.");
    }
    // The answer took a while: the guest may have left, and this TV may show another stay by now.
    const now = new Date(), still = await db.room.findUnique({ where: { id: room.id } });
    if (still?.stayId !== room.stayId || !occupied(still)) return reply.forbidden("This stay has ended.");
    const [charges, orders] = await Promise.all([
      db.wifiCharge.count({ where: { reservationId: room.reservationId, state: { in: ["WAITING", "SENDING", "UNSURE", "REFUSED", "MANUAL"] }, createdAt: { gte: new Date(now.getTime() - 60 * 86_400_000) } } }),
      db.roomOrder.count({ where: { roomId: room.id, stayId: room.stayId, state: { in: ["NEW", "PREPARING", "ON_THE_WAY"] } } }),
    ]);
    const pending = charges + orders;
    return { stay: room.stayId, items: bill.items, balanceCents: bill.balanceCents, currency: bill.currency ?? await currency(), more: bill.more, pending,
      canCheckOut: mode === "checkout" && !pending && leavesToday(still, now),
      why: mode !== "checkout" ? null : pending ? "Something is still being added to your bill." : leavesToday(still, now) ? null : REFUSED.date };
  });

  app.post("/api/tv/room/check-out", { bodyLimit: 1024 }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    const body = z.object({ stay: z.string().min(1).max(80), balanceCents: z.number().int().min(-1e12).max(1e12), currency: z.string().regex(/^[A-Z]{3}$/) }).strict().safeParse(req.body);
    if (!body.success) return reply.badRequest("Open your bill again, then check out.");
    const found = await roomTvFor(db, req);
    if (!found) return reply.unauthorized("Set up this TV.");
    if (asks.blocked(found.tv.id)) return reply.tooManyRequests("Please wait before trying again.");
    asks.fail(found.tv.id);
    if (billOnTv(await app.pmsStore.settings()) !== "checkout") return reply.forbidden("Please check out at reception.");
    const now = new Date();
    // One check-out per stay, however many TVs or presses. The room's lock is released before the PMS is asked.
    const asked = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Room" WHERE id = ${found.room.id} FOR UPDATE`;
      const room = await tx.room.findUniqueOrThrow({ where: { id: found.room.id } });
      if (room.stayId !== body.data.stay || !occupied(room) || !room.reservationId) return { stop: "This stay has ended." };
      if (!leavesToday(room, now)) return { stop: REFUSED.date };
      if (await tx.roomCheckOut.count({ where: { roomId: room.id, stayId: room.stayId, state: { in: RUNNING } } })) return { stop: "Your check-out has already started." };
      if (await tx.roomOrder.count({ where: { roomId: room.id, stayId: room.stayId, state: { in: ["NEW", "PREPARING", "ON_THE_WAY"] } } })
        || await tx.wifiCharge.count({ where: { reservationId: room.reservationId, state: { in: ["WAITING", "SENDING", "UNSURE", "REFUSED", "MANUAL"] }, createdAt: { gte: new Date(now.getTime() - 60 * 86_400_000) } } }))
        return { stop: "Something is still being added to your bill. Try again in a few minutes, or go to reception." };
      return { room, row: await tx.roomCheckOut.create({ data: { roomId: room.id, stayId: room.stayId, reservationId: room.reservationId, balanceCents: body.data.balanceCents, currency: body.data.currency } }) };
    });
    if (!asked.row) return reply.conflict(asked.stop);
    const answer: CheckOutResult = await app.pmsClient.checkOut({ room: asked.room.roomNumber, reservationId: asked.row.reservationId, balanceCents: body.data.balanceCents }).catch(() => ({ result: "unsure" as const }));
    const text = answer.result === "refused" ? REFUSED[answer.reason] : null;
    await db.roomCheckOut.updateMany({ where: { id: asked.row.id }, data: { state: answer.result.toUpperCase(), message: text } });
    if (answer.result !== "accepted") app.log.warn(`Check-out for room ${asked.room.roomNumber}: ${answer.result}`);
    return { state: answer.result === "accepted" ? "started" : answer.result, text: text ?? SAY[answer.result === "accepted" ? "started" : answer.result as "unsent" | "unsure"] };
  });

  app.get("/api/ops/check-outs", desk, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const now = new Date();
    const [settings, rows] = await Promise.all([app.pmsStore.settings(), db.roomCheckOut.findMany({ where: { askedAt: { gte: new Date(now.getTime() - 7 * 86_400_000) } }, orderBy: { askedAt: "desc" }, take: 2000, include: { room: { select: { roomNumber: true, stayId: true } } } })]);
    return { mode: billOnTv(settings), rows: rows.map((c) => { const state = checkOutState(c, c.room.stayId, now);
      return { id: c.id, room: c.room.roomNumber, askedAt: c.askedAt, balanceCents: Number(c.balanceCents), currency: c.currency, state, message: c.message, handledBy: c.handledBy,
        needsYou: !c.handledAt && (state === "late" || state === "unsure") }; }) };
  });
  app.post("/api/ops/check-outs/:id/handled", desk, async (req, reply) => {
    const { count } = await db.roomCheckOut.updateMany({ where: { id: (req.params as { id: string }).id, handledAt: null }, data: { handledAt: new Date(), handledBy: req.account!.username } });
    return count ? reply.code(204).send() : reply.conflict("Someone already dealt with this.");
  });
}
