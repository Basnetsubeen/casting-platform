import { randomUUID } from "node:crypto";
import type { Meeting, PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { fromGuestWifi } from "./guest-network.js";
import { endRoomStay } from "./portal-routes.js";

const MIN = 60_000;
/** Presenters connect before people sit down. */
const EARLY = 10 * MIN;
const OWN = "event:";
export const eventStay = (meetingId: string) => OWN + meetingId;
/** Null for a bedroom. Otherwise whether phones may pair now, and until when. */
export type CastGate = (roomNumber: string) => Promise<{ open: true; until: Date } | { open: false; message: string } | null>;

/** The event a meeting room belongs to now. One that is still running keeps the room until it ends. */
export const eventIn = (roomId: string, events: Meeting[], now: number) =>
  events.filter((e) => e.castRooms.includes(roomId) && +e.startsAt - EARLY <= now && +e.endsAt > now).sort((a, b) => +a.startsAt - +b.startsAt)[0];

/**
 * Casting in meeting rooms. Each event is a stay of its own in the room, so when it ends every phone it paired is refused at once,
 * the way a checkout works, and the next event starts with a new code and a clear screen.
 */
export function registerMeetingCasting(app: FastifyInstance, db: PrismaClient, clock = Date.now) {
  const desk = { preHandler: requirePermission("guests.manage") };
  const near = (now: number) => db.meeting.findMany({ where: { castRooms: { isEmpty: false }, startsAt: { lt: new Date(now + 1440 * MIN) }, endsAt: { gt: new Date(now) } }, orderBy: { startsAt: "asc" } });

  async function sync(roomNumber?: string) {
    const now = clock(), rooms = await db.room.findMany({ where: { OR: [{ meeting: true }, { stayId: { startsWith: OWN } }], ...(roomNumber && { roomNumber }) }, select: { id: true, roomNumber: true, stayId: true, meeting: true } });
    if (!rooms.length) return;
    const events = await near(now);
    for (const room of rooms) {
      const event = room.meeting ? eventIn(room.id, events, now) : undefined, held = room.stayId.startsWith(OWN);
      if (event ? room.stayId === eventStay(event.id) : !held) continue;
      const moved = await db.$transaction(async (tx) => {
        // An old code stops working in the same step.
        const { count } = await tx.room.updateMany({ where: { id: room.id, stayId: room.stayId }, data: { stayId: event ? eventStay(event.id) : randomUUID(), pairingCodeUntil: new Date(0) } });
        if (count) await tx.castSession.updateMany({ where: { roomId: room.id, status: "ACTIVE" }, data: { status: "TERMINATED", endedAt: new Date(now) } });
        return count > 0;
      });
      if (moved && held) await endRoomStay(app, room.roomNumber);
    }
  }
  const gate: CastGate = async (roomNumber) => {
    const room = await db.room.findUnique({ where: { roomNumber }, select: { id: true, meeting: true } });
    if (!room?.meeting) return null;
    await sync(roomNumber);
    const event = eventIn(room.id, await near(clock()), clock());
    return event ? { open: true, until: event.endsAt } : { open: false, message: "Nothing is booked in this room now. Casting opens ten minutes before an event." };
  };
  // A private event is never named on a screen or in a list other staff see from outside the room.
  const seen = (e: Meeting) => ({ title: e.onScreens ? e.title : "Private event", startsAt: e.startsAt, endsAt: e.endsAt });

  app.get("/api/rooms/:roomNumber/meeting", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden("Look at the screen in the room.");
    const room = await db.room.findUnique({ where: { roomNumber: (req.params as { roomNumber: string }).roomNumber } });
    if (!room?.meeting || !room.isActive) return reply.notFound("This isn’t a meeting room.");
    const now = clock(), events = (await near(now)).filter((e) => e.castRooms.includes(room.id)), on = eventIn(room.id, events, now);
    return { room: room.roomNumber, now: new Date(now), on: on ? seen(on) : null, next: events.filter((e) => e !== on).slice(0, 4).map(seen) };
  });
  app.get("/api/meeting-rooms", desk, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const now = clock(), [rooms, events] = await Promise.all([db.room.findMany({ where: { meeting: true }, orderBy: { roomNumber: "asc" },
      select: { id: true, roomNumber: true, chromecastIp: true, isActive: true, castSessions: { where: { status: "ACTIVE", expiresAt: { gt: new Date(now) } }, select: { guestDeviceId: true } } } }), near(now)]);
    return rooms.map(({ castSessions, ...r }) => { const on = eventIn(r.id, events, now), next = events.find((e) => e !== on && e.castRooms.includes(r.id));
      const show = (e?: Meeting) => (e ? { id: e.id, title: e.title, startsAt: e.startsAt, endsAt: e.endsAt } : null);
      return { ...r, phones: new Set(castSessions.map((s) => s.guestDeviceId)).size, on: show(on), next: show(next) }; });
  });
  app.put("/api/meeting-rooms/:roomNumber", desk, async (req, reply) => {
    const { roomNumber } = req.params as { roomNumber: string }, body = z.strictObject({ meeting: z.boolean() }).safeParse(req.body);
    if (!body.success) return reply.badRequest("Say whether this is a meeting room.");
    // Decided in the update itself, so a check-in at the same moment can't end up in a meeting room.
    const { count } = await db.room.updateMany({ where: { roomNumber, ...(body.data.meeting && { reservationId: null, OR: [{ guestDisplayName: null }, { guestDisplayName: "" }] }) }, data: { meeting: body.data.meeting } });
    if (!count) return (await db.room.findUnique({ where: { roomNumber } })) ? reply.conflict("A guest is checked in to this room.") : reply.notFound("Room not found.");
    await sync(roomNumber);
    return { meeting: body.data.meeting };
  });

  let timer: NodeJS.Timeout | undefined;
  app.addHook("onClose", async () => clearInterval(timer));
  return { gate, sync, start() {
    const run = () => void sync().catch((error: unknown) => app.log.warn({ error }, "Meeting rooms were not checked"));
    timer = setInterval(run, 15_000); timer.unref(); run();
  } };
}
