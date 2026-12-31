import type { ExpressBill, PrismaClient } from "@prisma/client";
import { Prisma } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { deliver } from "./hospitality.js";
import { occupied } from "./occupied.js";
import { verifySession, testCheckout, type CheckoutProvider } from "./stripe.js";

const publish = z.object({
  roomId: z.string().min(1).max(100), stayId: z.string().min(1).max(100),
  folio: z.string().trim().regex(/^[a-zA-Z0-9._-]{1,48}$/),
  currency: z.enum(["AUD", "USD", "EUR", "GBP", "NZD", "CAD"]),
  amountCents: z.number().int().min(100).max(99_999_999),
}).strict();
const paired = { tokenHash: { not: null }, resetId: null };
const pending = ["OPEN", "CREATING", "PENDING", "CANCELLING"];
const desk = { preHandler: requirePermission("guests.manage") };
const path = "/api/wifi/express";
const scope = (roomId: string, stayId: string) => roomId + ":" + stayId;

export function registerExpress(app: FastifyInstance, db: PrismaClient, currency: () => Promise<string>,
                                provider = testCheckout()) {
  const current = async (roomId: string, stayId: string) => {
    const room = await db.room.findFirst({ where: { id: roomId, stayId, tvs: { some: paired } } });
    return room && !room.meeting && occupied(room) ? room : null;
  };

  async function sync(b: ExpressBill, stripe: CheckoutProvider) {
    const where = { id: b.id, state: b.state, updatedAt: b.updatedAt };
    const nextCheck = new Date(Date.now() + 15_000);
    try {
      // Never mint a replacement after Stripe's idempotency window.
      if (!b.sessionId && Date.now() - b.createdAt.getTime() > 40 * 60_000) {
        await db.expressBill.updateMany({ where, data: { state: "REVIEW", url: null } });
        return;
      }
      let session = verifySession(b, await stripe(b, false));
      const sameStay = (await current(b.roomId, b.stayId))?.roomNumber === b.roomNumber;
      if (session.status === "open" && (!sameStay || b.cancelBy)) {
        // Persist the identifier even if expiration races completion.
        if (!b.sessionId) {
          await db.expressBill.updateMany({ where, data: { sessionId: session.id, state: "CANCELLING", cancelBy: b.cancelBy ?? "Turnover" } });
          return;
        }
        session = verifySession(b, await stripe(b, true));
        if (session.status === "open") throw new Error("Expiration unconfirmed");
      }
      const paid = session.status === "complete" && session.payment_status === "paid" && !!session.payment_intent;
      const expired = session.status === "expired" && session.payment_status === "unpaid";
      const state = paid ? (sameStay && !b.cancelBy ? "PAID" : "REVIEW")
        : expired ? "EXPIRED" : session.status === "open" ? "OPEN" : "PENDING";
      await db.expressBill.updateMany({ where, data: {
        sessionId: session.id, state, nextCheck, expiresAt: new Date(session.expires_at * 1000),
        url: state === "OPEN" ? session.url : null,
        ...(state === "PAID" && { guestMail: "QUEUED", deskMail: "QUEUED" }),
        ...(paid && { paidAt: new Date(), paymentId: session.payment_intent }),
        ...(expired && { activeStay: null }),
      } });
    } catch {
      // Keep the stay locked on ambiguous responses and hide the link until verified again.
      await db.expressBill.updateMany({ where, data: { url: null, nextCheck: new Date(Date.now() + 30_000) } });
      app.log.warn({ billId: b.id }, "Express payment could not be verified");
    }
  }

  let busy = false;
  async function reconcile() {
    if (!provider || busy) return;
    busy = true;
    try {
      const rows = await db.expressBill.findMany({ where: { state: { in: pending }, nextCheck: { lte: new Date() } },
        orderBy: { nextCheck: "asc" }, take: 40 });
      for (let i = 0; i < rows.length; i += 5)
        await Promise.all(rows.slice(i, i + 5).map(b => sync(b, provider)));
      const mail = await db.expressBill.findMany({ where: { paidAt: { not: null }, OR: [
        { guestMail: "QUEUED" }, { deskMail: "QUEUED" }] }, orderBy: { updatedAt: "asc" }, take: 10 });
      for (const b of mail) {
        try { await deliver(db, b, provider); }
        catch {
          await db.expressBill.updateMany({ where: { id: b.id, guestMail: "QUEUED" }, data: { guestMail: "CHECK" } });
          app.log.warn({ billId: b.id }, "Check payment notifications");
        }
      }
    } finally { busy = false; }
  }
  if (provider) {
    const timer = setInterval(() => void reconcile().catch(() => app.log.error("Express reconciliation unavailable")), 3000);
    timer.unref();
    app.addHook("onClose", async () => { clearInterval(timer); });
  }

  app.get(path, desk, async (_, reply) => {
    reply.header("Cache-Control", "no-store");
    const [rooms, bills, code] = await Promise.all([
      provider ? db.room.findMany({ where: { isActive: true, tvs: { some: paired } }, orderBy: { roomNumber: "asc" },
        select: { id: true, roomNumber: true, stayId: true, guestDisplayName: true, reservationId: true,
          isActive: true, guestDeparture: true, meeting: true } }) : [],
      db.expressBill.findMany({ where: { OR: [{ state: { notIn: ["EXPIRED", "POSTED"] } },
        { state: "POSTED", OR: [{ checkedOutAt: null }, { checkedOutAt: { gt: new Date(Date.now() - 86_400_000) } }] }] },
        orderBy: { createdAt: "desc" }, select: { id: true, roomNumber: true, folio: true, amountCents: true,
          currency: true, state: true, paymentId: true, checkedOutAt: true, deskMail: true, guestMail: true, createdBy: true, expiresAt: true, url: true } }),
      currency(),
    ]);
    return { enabled: !!provider, currency: code, rooms: rooms.filter(r => occupied(r) && !r.meeting)
      .map(({ id, roomNumber, stayId }) => ({ id, roomNumber, stayId })),
      bills: bills.map(({ url, ...bill }) => ({ ...bill, available: !!url && !!provider })) };
  });

  app.post(path, desk, async (req, reply) => {
    if (!provider) return reply.serviceUnavailable("Stripe test payments are disabled.");
    const input = publish.safeParse(req.body);
    if (!input.success || input.data.currency !== await currency()) return reply.badRequest("Check the folio, currency and balance.");
    const { roomId, stayId } = input.data;
    const room = await current(roomId, stayId);
    if (!room) return reply.conflict("The stay or TV changed. Refresh and verify the bill again.");
    let b: ExpressBill;
    try {
      b = await db.expressBill.create({ data: { ...input.data, activeStay: scope(roomId, stayId),
        roomNumber: room.roomNumber, createdBy: req.account!.username, nextCheck: new Date(Date.now() + 15_000) } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
        return reply.conflict("A balance already exists for this stay.");
      throw error;
    }
    req.auditTarget = "express/" + b.id;
    await sync(b, provider);
    return reply.code(202).send({ id: b.id });
  });

  app.post(path + "/:id/:action", desk, async (req, reply) => {
    const { id, action } = req.params as { id: string; action: string };
    if (!["cancel", "posted"].includes(action)) return reply.badRequest("Unknown action.");
    const posted = action === "posted";
    const updated = await db.expressBill.updateMany({
      where: { id, state: posted ? "PAID" : { in: ["OPEN", "CREATING"] } },
      data: posted ? { state: "POSTED", postedBy: req.account!.username, postedAt: new Date() }
        : { state: "CANCELLING", cancelBy: req.account!.username, url: null, nextCheck: new Date() },
    });
    if (!updated.count) return reply.conflict("This balance changed. Refresh and check its status.");
    return { ok: true };
  });

  async function forTv(roomId: string, stayId: string) {
    if (!provider) return null;
    const b = await db.expressBill.findUnique({ where: { activeStay: scope(roomId, stayId) } });
    if (!b || !["OPEN", "PENDING", "PAID", "POSTED"].includes(b.state)) return null;
    if (b.state === "OPEN" && (!b.url || !b.expiresAt || b.expiresAt.getTime() <= Date.now() ||
        Date.now() - b.updatedAt.getTime() > 60_000)) return null;
    return { amountCents: b.amountCents, currency: b.currency, state: b.state, url: b.url, expiresAt: b.expiresAt };
  }
  return { forTv, reconcile };
}
