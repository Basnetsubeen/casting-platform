import type { Prisma, PrismaClient, Room } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { idOf } from "../params.js";
import { zodMessage } from "../zod-message.js";
import { dayOf } from "./bookings.js";
import { messageFor, ownWords } from "./messages.js";
import { occupied, roomsNow } from "./occupied.js";

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** Nothing about the sender or the contents: others in the room may read it. */
const TEXTS: Record<"arrived" | "waiting", Record<string, [string, string]>> = {
  arrived: {
    en: ["A parcel for you", "It is waiting at the front desk."], de: ["Ein Paket für Sie", "Es liegt an der Rezeption bereit."],
    fr: ["Un colis pour vous", "Il vous attend à la réception."], es: ["Un paquete para usted", "Le espera en recepción."],
    it: ["Un pacco per Lei", "La aspetta alla reception."], pt: ["Uma encomenda para si", "Está à sua espera na receção."],
    zh: ["您有一个包裹", "请到前台领取。"], ja: ["お荷物が届いています", "フロントでお預かりしています。"], ko: ["택배가 도착했습니다", "프런트에서 보관하고 있습니다."],
  },
  waiting: {
    en: ["Your parcel is still here", "Please collect it at the front desk before you leave."], de: ["Ihr Paket ist noch hier", "Bitte holen Sie es vor Ihrer Abreise an der Rezeption ab."],
    fr: ["Votre colis est toujours ici", "Merci de le retirer à la réception avant votre départ."], es: ["Su paquete sigue aquí", "Recójalo en recepción antes de marcharse."],
    it: ["Il Suo pacco è ancora qui", "Lo ritiri alla reception prima di partire."], pt: ["A sua encomenda ainda está aqui", "Levante-a na receção antes de partir."],
    zh: ["您的包裹仍在前台", "请在离店前领取。"], ja: ["お荷物をお預かりしています", "ご出発前にフロントでお受け取りください。"], ko: ["택배가 아직 프런트에 있습니다", "떠나시기 전에 찾아가 주세요."],
  },
};
const tell = (db: PrismaClient | Prisma.TransactionClient, room: Room, kind: keyof typeof TEXTS) => db.roomMessage.create({ data: messageFor(room, ownWords(TEXTS[kind]), "Automatic") });

const wordsOf = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** The guest's whole last name is on the parcel. A hint for staff, never a decision. */
export function sameName(label: string, guest: Pick<Room, "guestDisplayName" | "guestLastName">) {
  const last = wordsOf(guest.guestLastName ?? ""), wanted = last.length ? last : wordsOf(guest.guestDisplayName ?? "").slice(-1), on = wordsOf(label);
  return wanted.length > 0 && wanted.every((w) => on.includes(w));
}

/** On the last day of a stay, once, and not at night. */
export async function remindParcels(db: PrismaClient, now = new Date()) {
  if (now.getHours() < 8 || now.getHours() >= 21) return;
  const due = await db.keptItem.findMany({ where: { kind: "parcel", doneAt: null, remindedAt: null, stayId: { not: null }, createdAt: { lt: new Date(now.getTime() - 12 * HOUR) } } });
  const roomOf = await roomsNow(db, due);
  for (const item of due) {
    const room = roomOf(item);
    if (!room?.guestDeparture || room.guestDeparture.getTime() - now.getTime() > DAY) continue;
    await db.$transaction(async (tx) => {
      if ((await tx.keptItem.updateMany({ where: { id: item.id, remindedAt: null, doneAt: null }, data: { remindedAt: now } })).count) await tell(tx, room, "waiting");
    });
  }
}

const line = (max: number) => z.string().trim().max(max).default("");
const item = z.strictObject({
  kind: z.enum(["parcel", "found"]), what: z.string().trim().min(1, "Say what it is").max(120), shelf: line(60), foundAt: line(80), label: line(80),
  room: z.string().trim().min(1).max(20).optional(), keepUntil: z.string().date("Choose a date").optional(),
}).refine((i) => i.kind !== "parcel" || i.room || i.label, "Choose a room, or write who it is for").refine((i) => i.kind !== "found" || i.room || i.foundAt, "Write where it was found");
const done = z.strictObject({ outcome: z.enum(["collected", "sent", "given", "discarded", "mistake"]), note: line(200) });

/** Rooms and devices → Parcels and lost property. */
export function registerKept(app: FastifyInstance, db: PrismaClient) {
  const desk = { preHandler: requirePermission("guests.manage") };

  app.get("/api/ops/kept", desk, async () => {
    // Everything that still waits, and what was handed over lately.
    const rows = [...await db.keptItem.findMany({ where: { doneAt: null }, orderBy: { createdAt: "desc" }, take: 1000 }), ...await db.keptItem.findMany({ where: { doneAt: { not: null } }, orderBy: { doneAt: "desc" }, take: 300 })];
    const roomOf = await roomsNow(db, rows), names = rows.some((r) => r.kind === "parcel" && !r.doneAt && !r.stayId) ? (await db.room.findMany({ orderBy: { roomNumber: "asc" } })).filter(occupied) : [];
    return rows.map((r) => {
      const now = roomOf(r);
      return { id: r.id, kind: r.kind, what: r.what, shelf: r.shelf, foundAt: r.foundAt, label: r.label, room: now?.roomNumber ?? r.roomNumber, guest: now?.guestDisplayName ?? null, left: !!r.stayId && !now,
        maybe: r.kind === "parcel" && !r.doneAt && !r.stayId ? names.filter((x) => sameName(r.label, x)).map((x) => x.roomNumber).slice(0, 5) : [],
        keepUntil: r.keepUntil ? dayOf(r.keepUntil) : null, at: r.createdAt, by: r.createdBy, done: r.doneAt ? { at: r.doneAt, by: r.doneBy, outcome: r.outcome, note: r.note } : null };
    });
  });

  /** Checks it, finds the guest, and keeps it. A guest who didn't have it before is told. */
  const keep = async (body: unknown, id: string | null, by: string): Promise<{ code: 400 | 404 | 409; message: string } | null> => {
    const b = item.safeParse(body);
    if (!b.success) return { code: 400, message: zodMessage(b.error) };
    const { room: number, keepUntil, ...rest } = b.data, parcel = rest.kind === "parcel";
    return db.$transaction(async (tx) => {
      const before = id ? await tx.keptItem.findUnique({ where: { id } }) : null;
      if (id && !before) return { code: 404, message: "It was removed. Reload the page." };
      const was = before && (await roomsNow(tx, [before]))(before), room = number ? await tx.room.findUnique({ where: { roomNumber: number } }) : null;
      if (number && !room) return { code: 404, message: "There is no room with that number." };
      // A guest who has left since keeps their parcel: staff may still change where it lies.
      const same = !!before?.stayId && parcel && (was ? was.id === room?.id : before.roomNumber === number);
      if (parcel && room && !same && !occupied(room)) return { code: 404, message: "Nobody is checked in to that room." };
      const data = { ...rest, keepUntil: keepUntil ? new Date(keepUntil + "T12:00") : null, ...(!same && { roomNumber: number ?? null, stayId: parcel && room ? room.stayId : null, reservationId: parcel && room ? room.reservationId : null, remindedAt: null }) };
      if (!id) await tx.keptItem.create({ data: { ...data, createdBy: by } });
      else if (!(await tx.keptItem.updateMany({ where: { id, doneAt: null }, data })).count) return { code: 409, message: "It was handed over already. Reload the page." };
      if (parcel && room && !same) await tell(tx, room, "arrived");
      return null;
    });
  };
  app.post("/api/ops/kept", desk, async (req, reply) => {
    const wrong = await keep(req.body, null, req.account!.username);
    return wrong ? reply.code(wrong.code).send({ message: wrong.message }) : reply.code(201).send({ ok: true });
  });
  app.put("/api/ops/kept/:id", desk, async (req, reply) => {
    const wrong = await keep(req.body, idOf(req), req.account!.username);
    return wrong ? reply.code(wrong.code).send({ message: wrong.message }) : reply.code(204).send();
  });
  app.post("/api/ops/kept/:id/done", desk, async (req, reply) => {
    const b = done.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    const { count } = await db.keptItem.updateMany({ where: { id: idOf(req), doneAt: null }, data: { ...b.data, doneAt: new Date(), doneBy: req.account!.username } });
    return count ? reply.code(204).send() : reply.conflict("It was handed over already. Reload the page.");
  });

  let timer: NodeJS.Timeout | null = null, running = false;
  app.addHook("onReady", async () => {
    timer = setInterval(() => {
      if (running) return;
      running = true;
      // Names don't stay longer than a claim may take.
      void remindParcels(db).then(() => db.keptItem.deleteMany({ where: { doneAt: { lt: new Date(Date.now() - 180 * DAY) } } }))
        .catch(() => app.log.warn("Parcel reminders could not be sent"))
        .finally(() => { running = false; });
    }, 5 * 60_000);
    timer.unref();
  });
  app.addHook("onClose", async () => { if (timer) clearInterval(timer); });
}
