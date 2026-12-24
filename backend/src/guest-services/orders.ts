import type { Prisma, PrismaClient, Room } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";

export type OrderLine = { itemId: string; name: string; qty: number; priceCents: number };
export type Money = { currency: string; posts: boolean };
const OPEN = ["NEW", "PREPARING", "ON_THE_WAY"];
/** Where each step may be taken from. Going back isn't offered: a delivered order is already on the bill. */
const FROM: Record<string, string[]> = { PREPARING: ["NEW"], ON_THE_WAY: ["NEW", "PREPARING"], DELIVERED: OPEN, CANCELLED: OPEN };

/** `totalCents` is what the guest saw and agreed to. */
export const orderCommand = z.object({
  type: z.literal("order"),
  lines: z.array(z.object({ id: z.string().min(1).max(80), qty: z.number().int().min(1).max(20) }).strict()).min(1).max(30),
  note: z.string().trim().max(300).optional(),
  totalCents: z.number().int().min(0).max(100_000_000),
}).strict();
export const cancelOrder = z.object({ type: z.literal("cancel-order"), id: z.string().min(1).max(80) }).strict();

type Hours = { opensAt: number | null; closesAt: number | null };
/** Whether a kitchen is open, by the hotel's clock. Closing before opening means it runs past midnight. */
export function isOpen({ opensAt, closesAt }: Hours, now: Date): boolean {
  if (opensAt === null || closesAt === null || opensAt === closesAt) return true;
  const m = now.getHours() * 60 + now.getMinutes();
  return opensAt < closesAt ? m >= opensAt && m < closesAt : m >= opensAt || m < closesAt;
}

/** Returns what to tell the guest when the order can't be taken. The caller holds the room's lock and has checked the stay. */
export async function placeOrder(tx: Prisma.TransactionClient, room: Room, source: string, command: z.infer<typeof orderCommand>, currency: string, now: Date): Promise<string | null> {
  if (await tx.roomOrder.count({ where: { roomId: room.id, stayId: room.stayId, state: { in: OPEN } } }) >= 5) return "You have several orders on the way. Please call the front desk to add more.";
  const wanted = new Map<string, number>();
  for (const l of command.lines) wanted.set(l.id, (wanted.get(l.id) ?? 0) + l.qty);
  const items = await tx.menuItemEntry.findMany({ where: { id: { in: [...wanted.keys()] } }, include: { menu: true } });
  const lines: OrderLine[] = [];
  let ready = 0;
  for (const [id, qty] of wanted) {
    const item = items.find((i) => i.id === id);
    if (!item?.isAvailable || item.priceCents === null || !item.menu.isActive || !item.menu.ordering) return `${item?.name ?? "Something you chose"} is no longer available.`;
    if (!isOpen(item.menu, now)) return `${item.menu.name} is closed right now.`;
    lines.push({ itemId: id, name: item.name, qty, priceCents: item.priceCents });
    ready = Math.max(ready, item.menu.readyMinutes);
  }
  const totalCents = lines.reduce((sum, l) => sum + l.qty * l.priceCents, 0);
  if (totalCents !== command.totalCents) return "A price has changed. Please check your order again.";
  await tx.roomOrder.create({ data: { roomId: room.id, stayId: room.stayId, reservationId: room.reservationId, source, lines, note: command.note || null, totalCents, currency, dueAt: new Date(now.getTime() + ready * 60_000) } });
  return null;
}
/** A guest may take an order back until the kitchen starts it. */
export const takeBack = async (tx: Prisma.TransactionClient, room: Room, id: string, now: Date) =>
  (await tx.roomOrder.updateMany({ where: { id, roomId: room.id, stayId: room.stayId, state: "NEW" }, data: { state: "CANCELLED", doneAt: now, handledBy: "Guest" } })).count > 0;

/** This stay's orders, for the room's own screens. */
export const roomOrders = (db: PrismaClient, room: Room, now: Date) => db.roomOrder.findMany({
  where: { roomId: room.id, stayId: room.stayId, createdAt: { gte: new Date(now.getTime() - 86_400_000) } }, orderBy: { createdAt: "desc" }, take: 20,
  select: { id: true, number: true, lines: true, totalCents: true, currency: true, state: true, createdAt: true, dueAt: true } });

export function registerOrders(app: FastifyInstance, db: PrismaClient, money: () => Promise<Money>) {
  const desk = { preHandler: requirePermission("guests.manage") };

  app.get("/api/ops/orders", desk, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const days = z.coerce.number().int().min(1).max(90).catch(7).parse((req.query as { days?: string }).days);
    const rows = await db.roomOrder.findMany({ where: { OR: [{ state: { in: OPEN } }, { createdAt: { gte: new Date(Date.now() - days * 86_400_000) } }] }, orderBy: { createdAt: "desc" }, take: 2000,
      include: { room: { select: { roomNumber: true } } } });
    return rows.map(({ room, stayId, roomId, reservationId, ...o }) => ({ ...o, room: room.roomNumber }));
  });

  app.post("/api/ops/orders/:id/state", desk, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z.object({ state: z.enum(["PREPARING", "ON_THE_WAY", "DELIVERED", "CANCELLED"]) }).strict().safeParse(req.body);
    if (!body.success) return reply.badRequest("Choose the next step for this order.");
    const { state } = body.data, now = new Date(), done = state === "DELIVERED" || state === "CANCELLED";
    const { posts } = await money();
    // The step and the charge are saved together, so a delivered order is billed once and never lost.
    const moved = await db.$transaction(async (tx) => {
      const { count } = await tx.roomOrder.updateMany({ where: { id, state: { in: FROM[state] } }, data: { state, handledBy: req.account!.username, doneAt: done ? now : null } });
      if (!count) return false;
      if (state !== "DELIVERED") return true;
      const o = await tx.roomOrder.findUniqueOrThrow({ where: { id }, include: { room: true } });
      if (!o.totalCents) return true;
      const gone = o.room.stayId !== o.stayId;
      await tx.wifiCharge.create({ data: { kind: "ORDER", codeId: "order:" + o.id, planId: "", planName: `Room order ${o.number}`, areaName: "Room orders", roomNumber: o.room.roomNumber, reservationId: o.reservationId,
        amountCents: o.totalCents, currency: o.currency, state: posts && !gone ? "WAITING" : "MANUAL", message: gone ? "The guest who ordered has checked out." : null } });
      return true;
    });
    if (!moved) return reply.conflict("Someone else already moved this order on. The list is up to date now.");
    return { state };
  });
}
