import type { PrismaClient, Room } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { occupied } from "./occupied.js";

const ID = "guest-texts", LONGEST = 320, PASS_MS = 10_000;
/** A message older than this has been on the TV long enough. A text about it would only confuse. */
const LATE_MS = 10 * 60_000;
const settings = z.strictObject({ on: z.boolean() });

const on = async (db: PrismaClient) => settings.safeParse((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload).data?.on === true;
export const hotelName = async (db: PrismaClient) => (await db.hotelLandingPage.findFirst({ select: { hotelName: true } }))?.hotelName ?? "Hotel";

/** What the guest's phone page shows. Null while the hotel doesn't offer it. Only the end of the number, because anyone who scanned the code sees this page. */
export async function textsFor(app: FastifyInstance, db: PrismaClient, room: Room) {
  const countries = await on(db) ? await app.texts?.countries() : null;
  if (!countries?.length) return null;
  const mine = await db.guestText.findFirst({ where: { roomId: room.id, stayId: room.stayId } });
  return { countries, number: mine ? "•••• " + mine.number.slice(-3) : null };
}

/** Sends reception's new messages to the guests who asked for texts, once each. Returns how many went out. */
export async function sendTexts(app: FastifyInstance, db: PrismaClient, now = new Date()): Promise<number> {
  const rows = await db.guestText.findMany({ include: { room: true } });
  if (!rows.length) return 0;
  const here = rows.filter((r) => r.room.stayId === r.stayId && occupied(r.room)), gone = rows.filter((r) => !here.includes(r));
  // The stay is part of the condition: a new guest may have confirmed a number since.
  for (const r of gone) await db.guestText.deleteMany({ where: { roomId: r.roomId, stayId: r.stayId } });
  if (!here.length || !await on(db) || !await app.texts?.countries()) return 0;
  const messages = await db.roomMessage.findMany({ where: { roomId: { in: here.map((r) => r.roomId) }, textedAt: null, readAt: null, sentAt: { gte: new Date(+now - LATE_MS) } }, orderBy: { sentAt: "asc" } });
  if (!messages.length) return 0;
  const hotel = await hotelName(db), stopped = new Set<string>();
  let sent = 0;
  for (const m of messages) {
    const to = here.find((r) => r.roomId === m.roomId)!;
    if (m.sentAt < to.since || stopped.has(m.roomId)) continue;
    // Marked first. When the provider doesn't answer, nobody knows whether the text went out, and the message is on the TV anyway.
    if (!(await db.roomMessage.updateMany({ where: { id: m.id, textedAt: null }, data: { textedAt: now } })).count) continue;
    // Plain characters only in our own words: one curly quote doubles what a text costs.
    const end = m.choices.length ? "\nAnswer on your room TV." : "", whole = `${hotel}: ${m.title}\n${m.body}`, more = "... Read the rest on your room TV.";
    const result = await app.texts!.send(to.number, whole.length + end.length <= LONGEST ? whole + end : whole.slice(0, LONGEST - more.length) + more);
    if (result === "sent") sent++;
    else if (result === "refused") { stopped.add(m.roomId); await db.guestText.deleteMany({ where: { roomId: to.roomId, number: to.number } }); }
    else break; // The next pass tries the other rooms.
  }
  return sent;
}

/** Reception's messages as texts, for guests who confirmed their number on the phone page (room-phone.ts). Off until the hotel turns it on. */
export function registerGuestTexts(app: FastifyInstance, db: PrismaClient) {
  app.get("/api/ops/messages/texts", { preHandler: requirePermission("guests.manage") }, async () => ({ on: await on(db), ready: !!await app.texts?.countries(), rooms: await db.guestText.count() }));
  app.put("/api/ops/messages/texts", { preHandler: requirePermission("config.manage") }, async (req, reply) => {
    const body = settings.safeParse(req.body);
    if (!body.success) return reply.badRequest("Choose on or off.");
    await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload: body.data }, update: { payload: body.data } });
    if (!body.data.on) await db.guestText.deleteMany();
    return reply.code(204).send();
  });

  let timer: NodeJS.Timeout | null = null, running = false;
  app.addHook("onReady", async () => {
    timer = setInterval(() => {
      if (running) return;
      running = true;
      void sendTexts(app, db).catch((err: unknown) => app.log.warn({ code: (err as { code?: string }).code }, "Messages to guests' phones could not be sent")).finally(() => { running = false; });
    }, PASS_MS);
    timer.unref();
  });
  app.addHook("onClose", async () => { if (timer) clearInterval(timer); });
}
