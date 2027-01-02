import type { Bookable, Booking, Prisma, PrismaClient, Room } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { idOf } from "../params.js";
import { zodMessage } from "../zod-message.js";
import { messageFor } from "./messages.js";
import { occupied } from "./occupied.js";

const MINUTE = 60_000, DAY = 86_400_000;
const two = (n: number) => String(n).padStart(2, "0");
const timeOf = (d: Date) => two(d.getHours()) + ":" + two(d.getMinutes());
const dayOf = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

const id = z.string().min(1).max(80);
export const bookCommand = z.strictObject({ type: z.literal("book"), bookableId: id, at: z.string().datetime(), people: z.number().int().min(1).max(50) });
export const cancelBooking = z.strictObject({ type: z.literal("cancel-booking"), id });

/** Every time of one day on the hotel's clock, free or not. */
export function timesOn(b: Pick<Bookable, "minutes" | "opens" | "closes" | "days">, day: Date): Date[] {
  if (!b.days.includes(day.getDay())) return [];
  const all: Date[] = [];
  for (let m = b.opens; m + b.minutes <= b.closes; m += b.minutes) {
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, m);
    // When the clocks go forward, an hour of the night doesn't exist.
    if (at.getHours() * 60 + at.getMinutes() === m) all.push(at);
  }
  return all;
}

type Db = PrismaClient | Prisma.TransactionClient;
/** The times with room for at least one more, by day. Staff aren't held to the notice, guests are, and to their departure. */
export async function freeTimes(db: Db, b: Bookable, now: Date, guest: Pick<Room, "guestDeparture"> | null) {
  const from = new Date(now.getTime() + (guest ? b.notice * MINUTE : 0)), days = Array.from({ length: b.ahead + 1 }, (_, i) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + i));
  const taken = await db.booking.findMany({ where: { bookableId: b.id, at: { gte: new Date(now.getTime() - DAY) } }, select: { at: true, minutes: true, people: true } });
  return days.map((d) => ({ day: dayOf(d), times: timesOn(b, d).filter((at) => at >= from && at > now && !(guest?.guestDeparture && at > guest.guestDeparture)).map((at) => {
    // By overlap, because staff may have changed the length since.
    const busy = taken.reduce((n, t) => (+t.at < +at + b.minutes * MINUTE && +t.at + t.minutes * MINUTE > +at ? n + t.people : n), 0);
    return { at: at.toISOString(), time: timeOf(at), left: b.places - busy };
  }).filter((x) => x.left > 0) })).filter((d) => d.times.length);
}

/** The guest's own, also after they moved to another room. */
const ownedBy = (room: Pick<Room, "stayId" | "reservationId">) => ({ OR: [{ stayId: room.stayId }, ...(room.reservationId ? [{ reservationId: room.reservationId }] : [])] });
const MOST_PER_STAY = 5;

/** What a guest can book, and what they have booked. */
export async function roomBookings(db: PrismaClient, room: Room, now: Date) {
  const [bookables, mine] = await Promise.all([
    db.bookable.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, about: true, minutes: true, most: true } }),
    db.booking.findMany({ where: { ...ownedBy(room), at: { gt: now } }, orderBy: { at: "asc" }, include: { bookable: { select: { name: true } } } }),
  ]);
  return { bookables, bookings: mine.map((m) => ({ id: m.id, name: m.bookable.name, at: m.at.toISOString(), day: dayOf(m.at), time: timeOf(m.at), people: m.people })) };
}
export async function guestTimes(db: PrismaClient, room: Room, bookableId: string, now: Date) {
  const b = await db.bookable.findFirst({ where: { id: bookableId, isActive: true } });
  return b && freeTimes(db, b, now, room);
}

const GONE = "That time is no longer free. Please choose another.";
/** Books it, or returns what to say. Holds the offer's row, so the last place goes to one of two who ask together. */
async function book(tx: Prisma.TransactionClient, want: { bookableId: string; at: string; people: number }, who: { room: Room | null; guest: boolean; label: string; source: string }, now: Date): Promise<string | null> {
  await tx.$queryRaw`SELECT id FROM "Bookable" WHERE id = ${want.bookableId} FOR UPDATE`;
  const b = await tx.bookable.findUnique({ where: { id: want.bookableId } });
  if (!b || (who.guest && !b.isActive)) return GONE;
  if (who.guest && want.people > b.most) return "That is too many people for one booking.";
  const at = new Date(want.at), free = (await freeTimes(tx, b, now, who.guest ? who.room : null)).flatMap((d) => d.times).find((x) => x.at === at.toISOString());
  if (!free || free.left < want.people) return GONE;
  if (who.guest) {
    const mine = await tx.booking.findMany({ where: { ...ownedBy(who.room!), at: { gt: now } }, select: { bookableId: true, at: true } });
    if (mine.length >= MOST_PER_STAY) return "You have five bookings already. Please ask the front desk.";
    if (mine.some((m) => m.bookableId === b.id && +m.at === +at)) return "You have booked this time already.";
  }
  await tx.booking.create({ data: { bookableId: b.id, at, minutes: b.minutes, people: want.people, source: who.source, label: who.label, roomNumber: who.room?.roomNumber, stayId: who.room?.stayId, reservationId: who.room?.reservationId } });
  return null;
}
export const bookFor = (tx: Prisma.TransactionClient, room: Room, source: string, want: z.infer<typeof bookCommand>, now: Date) => book(tx, want, { room, guest: true, label: "", source }, now);
export const takeBookingBack = async (tx: Prisma.TransactionClient, room: Room, bookingId: string, now: Date) => (await tx.booking.deleteMany({ where: { id: bookingId, ...ownedBy(room), at: { gt: now } } })).count > 0;

/** Our own words to the guest, in the TV's languages. {what}, {day} and {time} are filled in. */
const TEXTS: Record<"remind" | "cancelled", Record<string, [string, string]>> = {
  remind: {
    en: ["Reminder: {what}", "Your booking is today at {time}."], de: ["Erinnerung: {what}", "Ihre Buchung ist heute um {time} Uhr."],
    fr: ["Rappel : {what}", "Votre réservation est aujourd’hui à {time}."], es: ["Recordatorio: {what}", "Su reserva es hoy a las {time}."],
    it: ["Promemoria: {what}", "La Sua prenotazione è oggi alle {time}."], pt: ["Lembrete: {what}", "A sua reserva é hoje às {time}."],
    zh: ["提醒：{what}", "您的预约时间是今天 {time}。"], ja: ["お知らせ：{what}", "ご予約は本日 {time} です。"], ko: ["알림: {what}", "예약 시간은 오늘 {time}입니다."],
  },
  cancelled: {
    en: ["Your booking was cancelled", "{what}, {day} at {time}. Please ask the front desk for another time."], de: ["Ihre Buchung wurde storniert", "{what}, {day} um {time} Uhr. Für einen anderen Termin hilft Ihnen die Rezeption."],
    fr: ["Votre réservation a été annulée", "{what}, {day} à {time}. La réception vous proposera un autre horaire."], es: ["Su reserva se ha cancelado", "{what}, {day} a las {time}. Pida otra hora en recepción."],
    it: ["La Sua prenotazione è stata annullata", "{what}, {day} alle {time}. Per un altro orario si rivolga alla reception."], pt: ["A sua reserva foi cancelada", "{what}, {day} às {time}. Peça outro horário na receção."],
    zh: ["您的预约已取消", "{what}，{day} {time}。如需其他时间，请联系前台。"], ja: ["ご予約がキャンセルされました", "{what}、{day} {time}。別のお時間はフロントまでお問い合わせください。"], ko: ["예약이 취소되었습니다", "{what}, {day} {time}. 다른 시간은 프런트에 문의해 주세요."],
  },
};
/** A message on the TV of whoever booked, in the room they are in now. */
async function tell(tx: Prisma.TransactionClient, b: Booking & { bookable: Bookable }, kind: keyof typeof TEXTS) {
  const rooms = b.stayId ? await tx.room.findMany({ where: ownedBy({ stayId: b.stayId, reservationId: b.reservationId }) }) : [], room = rooms.find(occupied);
  if (!room) return;
  const words = Object.fromEntries(Object.entries(TEXTS[kind]).map(([language, text]) => {
    const gaps: Record<string, string> = { what: b.bookable.name, time: timeOf(b.at), day: new Intl.DateTimeFormat(language, { weekday: "long", day: "numeric", month: "long" }).format(b.at) };
    const [title, body] = text.map((s) => s.replace(/\{(\w+)\}/g, (_, g: string) => gaps[g]));
    return [language, { title, body }];
  }));
  await tx.roomMessage.create({ data: messageFor(room, { ...words.en, words }, "Automatic") });
}

/** An hour before, once. Not for what was booked just now: that guest knows. */
export async function remind(db: PrismaClient, now = new Date()) {
  const due = await db.booking.findMany({ where: { remindedAt: null, stayId: { not: null }, at: { gt: now, lte: new Date(now.getTime() + 60 * MINUTE) }, createdAt: { lt: new Date(now.getTime() - 60 * MINUTE) } }, include: { bookable: true } });
  for (const b of due) await db.$transaction(async (tx) => {
    const { count } = await tx.booking.updateMany({ where: { id: b.id, remindedAt: null }, data: { remindedAt: now } });
    if (count) await tell(tx, b, "remind");
  });
}

const minute = z.number().int().min(0).max(1440);
const bookable = z.strictObject({
  name: z.string().trim().min(1, "Enter a name").max(60), about: z.string().trim().max(300), minutes: z.number().int().min(5, "A booking takes at least 5 minutes").max(720),
  opens: minute, closes: minute, days: z.array(z.number().int().min(0).max(6)).min(1, "Choose at least one day").max(7),
  places: z.number().int().min(1).max(500), most: z.number().int().min(1).max(50), ahead: z.number().int().min(0).max(60), notice: z.number().int().min(0).max(10_080), isActive: z.boolean(),
}).refine((b) => b.opens + b.minutes <= b.closes, "It has to be open long enough for one booking").refine((b) => b.most <= b.places, "One booking can’t be for more people than there are places");
const staffBooking = z.strictObject({ bookableId: id, at: z.string().datetime(), people: z.number().int().min(1).max(500), room: z.string().trim().min(1).max(20).optional(), label: z.string().trim().max(60).default("") })
  .refine((b) => b.room || b.label, "Choose a room, or write who it is for");

/** Rooms and devices → Bookings. */
export function registerBookings(app: FastifyInstance, db: PrismaClient) {
  const desk = { preHandler: requirePermission("guests.manage") };
  app.get("/api/ops/bookables", desk, async () => {
    const rows = await db.bookable.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { bookings: { where: { at: { gt: new Date() } } } } } } });
    return rows.map(({ _count, ...b }) => ({ ...b, booked: _count.bookings }));
  });
  app.post("/api/ops/bookables", desk, async (req, reply) => {
    const b = bookable.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (await db.bookable.count() >= 30) return reply.conflict("Thirty is the most.");
    return reply.code(201).send(await db.bookable.create({ data: b.data }));
  });
  app.put("/api/ops/bookables/:id", desk, async (req, reply) => {
    const b = bookable.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    const { count } = await db.bookable.updateMany({ where: { id: idOf(req) }, data: b.data });
    return count ? reply.code(204).send() : reply.notFound("It was removed. Reload the page.");
  });
  app.delete("/api/ops/bookables/:id", desk, async (req, reply) => {
    const { count } = await db.bookable.deleteMany({ where: { id: idOf(req), bookings: { none: { at: { gt: new Date() } } } } });
    return count || !await db.bookable.findUnique({ where: { id: idOf(req) } }) ? reply.code(204).send() : reply.conflict("Guests have booked it. Switch it off, and cancel their bookings first.");
  });
  app.get("/api/ops/bookables/:id/times", desk, async (req, reply) => {
    const b = await db.bookable.findUnique({ where: { id: idOf(req) } });
    return b ? freeTimes(db, b, new Date(), null) : reply.notFound("It was removed. Reload the page.");
  });

  app.get("/api/ops/bookings", desk, async () => {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const rows = await db.booking.findMany({ where: { at: { gte: today } }, orderBy: { at: "asc" }, take: 1000, include: { bookable: { select: { name: true } } } });
    const rooms = (await db.room.findMany({ where: { OR: [{ stayId: { in: rows.flatMap((r) => r.stayId ?? []) } }, { reservationId: { in: rows.flatMap((r) => r.reservationId ?? []) } }] } })).filter(occupied);
    return rows.map((r) => {
      const now = r.stayId ? rooms.find((x) => x.stayId === r.stayId || (r.reservationId && x.reservationId === r.reservationId)) : undefined;
      return { id: r.id, bookableId: r.bookableId, what: r.bookable.name, at: r.at, day: dayOf(r.at), time: timeOf(r.at), minutes: r.minutes, people: r.people, room: now?.roomNumber ?? r.roomNumber, guest: now?.guestDisplayName ?? null, left: !!r.stayId && !now, label: r.label, source: r.source };
    });
  });
  app.post("/api/ops/bookings", desk, async (req, reply) => {
    const b = staffBooking.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    const room = b.data.room ? await db.room.findUnique({ where: { roomNumber: b.data.room } }) : null;
    if (b.data.room && (!room || !occupied(room))) return reply.notFound("Nobody is checked in to that room.");
    const refused = await db.$transaction((tx) => book(tx, b.data, { room, guest: false, label: b.data.label, source: "staff" }, new Date()));
    return refused ? reply.conflict(refused) : reply.code(201).send({ ok: true });
  });
  app.delete("/api/ops/bookings/:id", desk, async (req, reply) => {
    await db.$transaction(async (tx) => {
      const b = await tx.booking.findUnique({ where: { id: idOf(req) }, include: { bookable: true } });
      // Two people on the desk pressing it together tell the guest once.
      if (b && (await tx.booking.deleteMany({ where: { id: b.id } })).count && b.at > new Date()) await tell(tx, b, "cancelled");
    });
    return reply.code(204).send();
  });

  let timer: NodeJS.Timeout | null = null, running = false;
  app.addHook("onReady", async () => {
    timer = setInterval(() => {
      if (running) return;
      running = true;
      void remind(db).then(() => db.booking.deleteMany({ where: { at: { lt: new Date(Date.now() - 30 * DAY) } } }))
        .catch(() => app.log.warn("Booking reminders could not be sent"))
        .finally(() => { running = false; });
    }, MINUTE);
    timer.unref();
  });
  app.addHook("onClose", async () => { if (timer) clearInterval(timer); });
}
