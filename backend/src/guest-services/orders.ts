import type { Prisma, PrismaClient, Room } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { occupied } from "./occupied.js";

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

/** What guests can see on the menus now, and whether each kitchen is open. */
export const openMenus = async (db: PrismaClient, now: Date) =>
  (await db.hotelMenu.findMany({ where: { isActive: true }, include: { items: { where: { isAvailable: true }, orderBy: { sortOrder: "asc" } } }, orderBy: { sortOrder: "asc" } }))
    .map((m) => ({ ...m, open: isOpen(m, now) }));

const totalOf = (lines: OrderLine[]) => lines.reduce((sum, l) => sum + l.qty * l.priceCents, 0);

const LEFT = "The guest who ordered has checked out.";
/** Puts a finished order on the bill. `wait` says why staff must decide first. */
const billOrder = (tx: Prisma.TransactionClient, o: { id: string; number: number; totalCents: number; currency: string; reservationId: string | null }, roomNumber: string, name: string, posts: boolean, wait: string | null) =>
  tx.wifiCharge.create({ data: { kind: "ORDER", codeId: "order:" + o.id, planId: "", planName: `${name} ${o.number}`, areaName: "Room orders", roomNumber, reservationId: o.reservationId,
    amountCents: o.totalCents, currency: o.currency, state: posts && !wait ? "WAITING" : "MANUAL", message: wait } });

/** Already taken from the fridge, so it is finished and billed at once. An empty room means the last guest took it. */
async function takeMinibar(tx: Prisma.TransactionClient, room: Room, source: string, by: string, lines: OrderLine[], { currency, posts }: Money, now: Date) {
  const gone = !occupied(room);
  const o = await tx.roomOrder.create({ data: { roomId: room.id, stayId: gone ? "left:" + room.stayId : room.stayId, reservationId: gone ? null : room.reservationId, source, lines, minibar: true, totalCents: totalOf(lines), currency, state: "DELIVERED", dueAt: now, doneAt: now, handledBy: by } });
  if (o.totalCents) await billOrder(tx, o, room.roomNumber, "Minibar", posts, gone ? LEFT : null);
}

/** Returns what to tell the guest when the order can't be taken. The caller holds the room's lock and has checked the stay. */
export async function placeOrder(tx: Prisma.TransactionClient, room: Room, source: string, command: z.infer<typeof orderCommand>, { currency, posts }: Money, now: Date): Promise<string | null> {
  const wanted = new Map<string, number>();
  for (const l of command.lines) wanted.set(l.id, (wanted.get(l.id) ?? 0) + l.qty);
  const items = await tx.menuItemEntry.findMany({ where: { id: { in: [...wanted.keys()] } }, include: { menu: true } });
  const lines: OrderLine[] = [], minibar: OrderLine[] = [];
  let ready = 0;
  for (const [id, qty] of wanted) {
    const item = items.find((i) => i.id === id);
    if (!item?.isAvailable || item.priceCents === null || !item.menu.isActive || !(item.menu.ordering || item.menu.minibar)) return `${item?.name ?? "Something you chose"} is no longer available.`;
    const line = { itemId: id, name: item.name, qty, priceCents: item.priceCents };
    if (item.menu.minibar) { minibar.push(line); continue; }
    if (!isOpen(item.menu, now)) return `${item.menu.name} is closed right now.`;
    lines.push(line);
    ready = Math.max(ready, item.menu.readyMinutes);
  }
  const totalCents = totalOf(lines);
  if (totalCents + totalOf(minibar) !== command.totalCents) return "A price has changed. Please check your order again.";
  if (lines.length && await tx.roomOrder.count({ where: { roomId: room.id, stayId: room.stayId, state: { in: OPEN } } }) >= 5) return "You have several orders on the way. Please call the front desk to add more.";
  if (minibar.length) await takeMinibar(tx, room, source, "Guest", minibar, { currency, posts }, now);
  if (!lines.length) return null;
  await tx.roomOrder.create({ data: { roomId: room.id, stayId: room.stayId, reservationId: room.reservationId, source, lines, note: command.note || null, totalCents, currency, dueAt: new Date(now.getTime() + ready * 60_000) } });
  return null;
}
/** A guest may take an order back until the kitchen starts it. */
export const takeBack = async (tx: Prisma.TransactionClient, room: Room, id: string, now: Date) =>
  (await tx.roomOrder.updateMany({ where: { id, roomId: room.id, stayId: room.stayId, state: "NEW" }, data: { state: "CANCELLED", doneAt: now, handledBy: "Guest" } })).count > 0;

/** This stay's orders, for the room's own screens. */
export const roomOrders = (db: PrismaClient, room: Room, now: Date) => db.roomOrder.findMany({
  where: { roomId: room.id, stayId: room.stayId, createdAt: { gte: new Date(now.getTime() - 86_400_000) } }, orderBy: { createdAt: "desc" }, take: 20,
  select: { id: true, number: true, lines: true, totalCents: true, currency: true, state: true, minibar: true, createdAt: true, dueAt: true } });

/** What a housekeeper found missing. Returns why it can't be recorded. */
export function recordMinibar(db: PrismaClient, roomNumber: string, wanted: { id: string; qty: number }[], by: string, cash: Money, now: Date): Promise<string | null> {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Room" WHERE "roomNumber" = ${roomNumber} FOR UPDATE`;
    const room = await tx.room.findUnique({ where: { roomNumber } });
    if (!room?.isActive) return "This room isn’t in use.";
    const lines: OrderLine[] = [];
    for (const l of wanted) {
      const item = await tx.menuItemEntry.findFirst({ where: { id: l.id, isAvailable: true, menu: { minibar: true, isActive: true } } });
      if (!item || item.priceCents === null) return "An item is no longer in the minibar list. Reload the page.";
      lines.push({ itemId: item.id, name: item.name, qty: l.qty, priceCents: item.priceCents });
    }
    await takeMinibar(tx, room, "staff", by, lines, cash, now);
    return null;
  });
}
/** Only what the housekeeper saw: something taken since then stays on the list. */
export const refillMinibar = async (db: PrismaClient, roomNumber: string, until: Date) =>
  (await db.roomOrder.updateMany({ where: { minibar: true, refilledAt: null, room: { roomNumber }, createdAt: { lte: until } }, data: { refilledAt: new Date() } })).count > 0;
/** One room's fridge: what can be in it, and what to put back. */
export async function minibarView(db: PrismaClient, roomNumber: string) {
  const [menus, taken] = await Promise.all([
    db.hotelMenu.findMany({ where: { minibar: true, isActive: true }, orderBy: { sortOrder: "asc" }, select: { items: { where: { isAvailable: true, priceCents: { not: null } }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, priceCents: true } } } }),
    db.roomOrder.findMany({ where: { minibar: true, refilledAt: null, room: { roomNumber } }, orderBy: { createdAt: "asc" }, take: 200 })]);
  const back = new Map<string, number>();
  for (const o of taken) for (const l of o.lines as OrderLine[]) back.set(l.name, (back.get(l.name) ?? 0) + l.qty);
  return { items: menus.flatMap((m) => m.items), refill: taken.length ? { until: taken.at(-1)!.createdAt, items: [...back].map(([name, qty]) => ({ name, qty })) } : null };
}

export function registerOrders(app: FastifyInstance, db: PrismaClient, money: () => Promise<Money>, biller: (o: { printed: string[] }) => Promise<"us" | "till" | "unsure"> = async () => "us") {
  const desk = { preHandler: requirePermission("guests.manage") };

  app.get("/api/ops/orders", desk, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const days = z.coerce.number().int().min(1).max(90).catch(7).parse((req.query as { days?: string }).days);
    const rows = await db.roomOrder.findMany({ where: { OR: [{ state: { in: OPEN } }, { createdAt: { gte: new Date(Date.now() - days * 86_400_000) } }] }, orderBy: { createdAt: "desc" }, take: 2000,
      include: { room: { select: { roomNumber: true } } } });
    return rows.map(({ room, stayId, roomId, reservationId, ...o }) => ({ ...o, room: room.roomNumber }));
  });

  /** What to put back in each fridge, and what a housekeeper can record. */
  app.get("/api/ops/minibar", desk, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const [taken, menus, rooms, { currency }] = await Promise.all([
      db.roomOrder.findMany({ where: { minibar: true, refilledAt: null }, orderBy: { createdAt: "asc" }, take: 5000, include: { room: { select: { roomNumber: true } } } }),
      db.hotelMenu.findMany({ where: { minibar: true, isActive: true }, orderBy: { sortOrder: "asc" }, select: { name: true, items: { where: { isAvailable: true, priceCents: { not: null } }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, priceCents: true } } } }),
      db.room.findMany({ where: { isActive: true, meeting: false }, orderBy: { roomNumber: "asc" }, select: { roomNumber: true } }), money()]);
    const refill = new Map<string, { room: string; since: Date; until: Date; items: Map<string, number> }>();
    for (const o of taken) {
      const r = refill.get(o.room.roomNumber) ?? { room: o.room.roomNumber, since: o.createdAt, until: o.createdAt, items: new Map() };
      r.until = o.createdAt;
      for (const l of o.lines as OrderLine[]) r.items.set(l.name, (r.items.get(l.name) ?? 0) + l.qty);
      refill.set(r.room, r);
    }
    return { currency, menus, rooms: rooms.map((r) => r.roomNumber), refill: [...refill.values()].map((r) => ({ ...r, items: [...r.items].map(([name, qty]) => ({ name, qty })) })) };
  });
  app.post("/api/ops/minibar", desk, async (req, reply) => {
    const b = z.object({ room: z.string().min(1).max(40), lines: orderCommand.shape.lines }).strict().safeParse(req.body);
    if (!b.success) return reply.badRequest("Choose a room and at least one item.");
    const refused = await recordMinibar(db, b.data.room, b.data.lines, req.account!.username, await money(), new Date());
    return refused ? reply.conflict(refused) : reply.code(204).send();
  });
  app.post("/api/ops/minibar/:room/refilled", desk, async (req, reply) => {
    const b = z.object({ until: z.string().datetime() }).strict().safeParse(req.body);
    if (!b.success) return reply.badRequest("Reload the page.");
    return await refillMinibar(db, (req.params as { room: string }).room, new Date(b.data.until)) ? reply.code(204).send() : reply.conflict("Someone already refilled this room.");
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
      const by = await biller(o);
      if (by === "till") return true;
      await billOrder(tx, o, o.room.roomNumber, "Room order", posts, o.room.stayId !== o.stayId ? LEFT : by === "unsure" ? "The till may have billed this order. Check there first." : null);
      return true;
    });
    if (!moved) return reply.conflict("Someone else already moved this order on. The list is up to date now.");
    return { state };
  });
}
