import { idOf as key } from "../params.js";
import type { PrismaClient, Room } from "@prisma/client";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { zodMessage } from "../zod-message.js";
import { languageOf } from "./language.js";
import { occupied } from "./occupied.js";

const text = { title: z.string().trim().min(1).max(60), body: z.string().trim().min(1).max(500) };
/** The same message in other languages, for guests whose booking names one. */
export const words = z.record(z.string().regex(/^[a-z]{2}$/), z.strictObject(text)).refine((w) => Object.keys(w).length <= 20);
export const message = z.object({ ...text, words: words.optional(), choices: z.array(z.string().trim().min(1).max(24)).max(4).refine((c) => new Set(c).size === c.length, "Two answers are the same.").optional() }).strict();
const template = message.extend({ name: z.string().trim().min(1, "Enter a name").max(60) });
const group = z.object({ name: z.string().trim().min(1, "Enter a name").max(60), rooms: z.array(z.string().min(1).max(40)).min(1, "Choose at least one room").max(1000) }).strict();

type Guest = Pick<Room, "id" | "roomNumber" | "guestDisplayName" | "guestLanguage">;
/** The message in the guest's language, if there are words for it. Fills {guest} and {room} for each room. A guest without a name is called "guest". */
export const messageFor = (r: Guest, m: Omit<z.infer<typeof message>, "words"> & { words?: unknown }, sentBy: string) => {
  const other = (m.words ?? {}) as z.infer<typeof words>, language = languageOf(r.guestLanguage), { title, body } = language && Object.hasOwn(other, language) ? other[language] : m;
  const fill = (s: string, max: number) => s.replace(/\{guest\}/gi, () => r.guestDisplayName?.trim() || "guest").replace(/\{room\}/gi, () => r.roomNumber).slice(0, max);
  return { roomId: r.id, title: fill(title, 100), body: fill(body, 700), sentBy, ...(m.choices?.length ? { choices: m.choices } : {}) };
};

/** Our own message in every language we wrote it in: title and body, with {gaps} filled in for each. */
export function ownWords(texts: Record<string, [string, string]>, gaps: (language: string) => Record<string, string> = () => ({})) {
  const words = Object.fromEntries(Object.entries(texts).map(([language, text]) => {
    const fill = gaps(language), [title, body] = text.map((s) => s.replace(/\{(\w+)\}/g, (_, g: string) => fill[g]));
    return [language, { title, body }];
  }));
  return { ...words.en, words };
}

export function registerGuestMessages(app: FastifyInstance, db: PrismaClient) {
  const desk = { preHandler: requirePermission("guests.manage") };
  const saving = async <T,>(reply: FastifyReply, run: () => Promise<T>) => {
    try { return await run(); } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "P2002") return reply.conflict("That name is already used.");
      if (code === "P2025") return reply.notFound("It was removed. Reload the page.");
      throw e;
    }
  };
  const inHouse = async () => (await db.room.findMany({ where: { isActive: true }, orderBy: { roomNumber: "asc" } })).filter(occupied);

  app.get("/api/ops/message-templates", desk, async () => db.messageTemplate.findMany({ orderBy: { name: "asc" } }));
  app.post("/api/ops/message-templates", desk, async (req, reply) => {
    const b = template.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    return saving(reply, async () => reply.code(201).send(await db.messageTemplate.create({ data: b.data })));
  });
  app.put("/api/ops/message-templates/:id", desk, async (req, reply) => {
    const b = template.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    return saving(reply, () => db.messageTemplate.update({ where: { id: key(req) }, data: b.data }));
  });
  app.delete("/api/ops/message-templates/:id", desk, async (req, reply) => {
    await db.messageTemplate.deleteMany({ where: { id: key(req) } });
    return reply.code(204).send();
  });

  const stays = async (rooms: string[]) => (await inHouse()).filter((r) => rooms.includes(r.roomNumber)).map((r) => r.stayId);
  app.get("/api/ops/guest-groups", desk, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const [groups, rooms] = await Promise.all([db.guestGroup.findMany({ orderBy: { name: "asc" } }), inHouse()]);
    const languages: Record<string, number> = {};
    for (const r of rooms) { const l = languageOf(r.guestLanguage); if (l) languages[l] = (languages[l] ?? 0) + 1; }
    return { languages, groups: groups.map((g) => ({ id: g.id, name: g.name, pictures: g.pictures, rooms: rooms.filter((r) => g.stays.includes(r.stayId)).map((r) => r.roomNumber), left: g.stays.length - rooms.filter((r) => g.stays.includes(r.stayId)).length })), rooms: rooms.map((r) => r.roomNumber) };
  });
  app.post("/api/ops/guest-groups", desk, async (req, reply) => {
    const b = group.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    const ids = await stays(b.data.rooms);
    if (ids.length !== new Set(b.data.rooms).size) return reply.badRequest("A group can only hold rooms with a guest checked in.");
    return saving(reply, async () => reply.code(201).send({ id: (await db.guestGroup.create({ data: { name: b.data.name, stays: ids } })).id }));
  });
  app.put("/api/ops/guest-groups/:id", desk, async (req, reply) => {
    const b = group.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    const ids = await stays(b.data.rooms);
    if (ids.length !== new Set(b.data.rooms).size) return reply.badRequest("A group can only hold rooms with a guest checked in.");
    return saving(reply, async () => ({ id: (await db.guestGroup.update({ where: { id: key(req) }, data: { name: b.data.name, stays: ids } })).id }));
  });
  app.put("/api/ops/guest-groups/:id/pictures", desk, async (req, reply) => {
    const b = z.strictObject({ pictures: z.array(z.string().min(1).max(80)).max(60, "Sixty pictures is the most.") }).safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    const pictures = [...new Set(b.data.pictures)];
    return saving(reply, () => db.$transaction(async (tx) => {
      if (await tx.mediaGallery.count({ where: { id: { in: pictures }, type: "IMAGE", uploaded: true, isActive: true } }) !== pictures.length) return reply.badRequest("A picture was removed from the media library. Reload the page.");
      const g = await tx.guestGroup.update({ where: { id: key(req) }, data: { pictures } });
      // It stays out of the gallery even when the group is deleted: a wedding's pictures aren't for the next guests.
      await tx.mediaGallery.updateMany({ where: { id: { in: pictures } }, data: { groupOnly: true } });
      return { id: g.id };
    }));
  });
  app.get("/api/ops/guest-groups/library", desk, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    return db.mediaGallery.findMany({ where: { type: "IMAGE", uploaded: true, isActive: true }, orderBy: { createdAt: "desc" }, take: 500, select: { id: true, title: true, url: true, groupOnly: true } });
  });
  app.delete("/api/ops/guest-groups/:id", desk, async (req, reply) => {
    await db.guestGroup.deleteMany({ where: { id: key(req) } });
    return reply.code(204).send();
  });
  app.post("/api/ops/guest-groups/:id/message", desk, async (req, reply) => {
    const b = message.safeParse(req.body);
    if (!b.success) return reply.badRequest("Enter a title (up to 60 characters) and a message (up to 500).");
    const g = await db.guestGroup.findUnique({ where: { id: key(req) } });
    if (!g) return reply.notFound("It was removed. Reload the page.");
    const rooms = (await inHouse()).filter((r) => g.stays.includes(r.stayId));
    if (!rooms.length) return reply.conflict("Everyone in this group has checked out.");
    await db.roomMessage.createMany({ data: rooms.map((r) => messageFor(r, b.data, req.account!.username)) });
    return { sent: rooms.length };
  });

  /** Questions staff asked, and what the guests picked. */
  app.get("/api/ops/message-answers", desk, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const rows = await db.roomMessage.findMany({ where: { NOT: { choices: { isEmpty: true } }, sentAt: { gte: new Date(Date.now() - 7 * 86_400_000) } }, orderBy: { sentAt: "desc" }, take: 1000,
      select: { id: true, title: true, sentAt: true, readAt: true, reply: true, room: { select: { roomNumber: true } } } });
    return rows.map(({ room, ...m }) => ({ ...m, room: room.roomNumber }));
  });

  /** Every room at a glance. No guest names, so everyone who can see devices may open it. */
  app.get("/api/ops/room-board", { preHandler: requirePermission("system.view") }, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const now = new Date();
    const rooms = await db.room.findMany({ where: { isActive: true }, orderBy: { roomNumber: "asc" }, select: { roomNumber: true, isActive: true, stayId: true, guestDisplayName: true, reservationId: true, guestDeparture: true,
      tablet: { select: { lastSeen: true, privacy: true, tokenHash: true } }, tvs: { select: { lastSeen: true, tokenHash: true } }, wakeUpCall: { select: { at: true, snoozedUntil: true, answeredAt: true } },
      requests: { where: { doneAt: null }, select: { title: true } }, messages: { where: { readAt: null }, select: { id: true } }, orders: { where: { state: { in: ["NEW", "PREPARING", "ON_THE_WAY"] } }, select: { state: true, dueAt: true } },
      castSessions: { where: { status: "ACTIVE", expiresAt: { gt: now } }, select: { id: true } } } });
    return rooms.map((r) => ({ room: r.roomNumber, occupied: occupied(r), leaves: r.guestDeparture, privacy: occupied(r) && !!r.tablet?.privacy,
      tablet: r.tablet?.tokenHash ? { lastSeen: r.tablet.lastSeen } : null, tvs: r.tvs.filter((t) => t.tokenHash).map((t) => ({ lastSeen: t.lastSeen })),
      casting: r.castSessions.length, requests: r.requests.length, orders: r.orders.length, late: r.orders.some((o) => o.dueAt < now), unread: r.messages.length,
      wakeUp: r.wakeUpCall && !r.wakeUpCall.answeredAt ? r.wakeUpCall.snoozedUntil ?? r.wakeUpCall.at : null }));
  });
}
