import {mediaPolicy,roomMedia} from "./fleet/editions.js";
import { readPolicy } from "./fleet/execute.js";
import { sharedRead } from "./tablet-catalog.js";
import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AttemptLimiter } from "./attempt-limiter.js";
import { requirePermission } from "./auth.js";
import { fromGuestWifi } from "./guest-network.js";
import { occupied } from "./guest-services/occupied.js";
import { setWake, validWakeTime } from "./guest-services/wake.js";
import { control, roomControls, scene, temperature } from "./room-controls.js";

const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");
const slot = z.enum(["morning", "focus", "movie", "night"]);
const routine = z.object({
  scene: scene.optional(),
  temperature: temperature.optional(),
  curtain: z.enum(["open", "close"]).optional(),
  tv: z.boolean().optional(),
  privacy: z.boolean().optional(),
}).strict().refine(v => Object.keys(v).length > 0);
const routines = z.partialRecord(slot, routine);
const request = z.discriminatedUnion("type", [
  z.object({ type: z.literal("routine"), slot, settings: routine.nullable() }).strict(),
  z.object({ type: z.literal("privacy"), value: z.boolean() }).strict(),
  z.object({ type: z.literal("alarm"), at: z.string().datetime().nullable() }).strict(),
  z.object({ type: z.literal("request"), title: z.string().min(1).max(60) }).strict(),
  z.object({ type: z.literal("cancel"), id: z.string().max(80) }).strict(),
  ...control.options,
]);
const action = z.object({ stay: z.guid(), command: request }).strict();
// The iPad rings from wakeAt alone, so hand it the next ring time and nothing once answered.
const ring = (call: { at: Date; snoozedUntil: Date | null; answeredAt: Date | null } | null) =>
  call && !call.answeredAt ? (call.snoozedUntil ?? call.at) : null;
const fields = { id: true, title: true, createdAt: true, doneAt: true };
const tokenFor = (req: FastifyRequest) => {
  const value = req.headers.cookie?.match(/(?:^|; *)hotelTablet=([a-f0-9]{64})(?:;|$)/)?.[1];
  return value ? hash(value) : "invalid";
};

export function registerTablets(app: FastifyInstance, db: PrismaClient) {
  const controls = roomControls(process.env, app.experience);
  const attempts = new AttemptLimiter(12, 60_000);
  const commands = new AttemptLimiter(60, 60_000);
  const readHotel = sharedRead(async () => db.hotelLandingPage.findFirst({ select: { hotelName: true, heroImageUrl: true,
      backgroundImageUrl: true, weatherDisplay: true, pairingSiteHost: true } }));
  const readCatalog = sharedRead(async () => {
    const now = new Date();
    return Promise.all([
      readPolicy(db), app.localInfo.snapshot(),
      db.hotelMenu.findMany({ where: { isActive: true }, orderBy: { sortOrder: "asc" },
        select: { name: true, category: true, items: { where: { isAvailable: true }, orderBy: { sortOrder: "asc" },
          select: { name: true, price: true, description: true } } } }),
      db.hotelService.findMany({ where: { isActive: true }, orderBy: { sortOrder: "asc" },
        select: { name: true, description: true, phoneNumber: true, hours: true } }),
      db.announcement.findMany({ where: { isActive: true, AND: [
        { OR: [{ startDate: null }, { startDate: { lte: now } }] }, { OR: [{ endDate: null }, { endDate: { gt: now } }] },
      ] }, select: { title: true, message: true }, take: 12 }),
      db.iptvChannel.findMany({ where: { isActive: true }, select: { id:true, number: true, name: true, kind: true }, orderBy: { number: "asc" } }),
    ] as const);
  });

  app.get("/api/ops/tablets", { preHandler: requirePermission("guests.manage") }, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const rooms = await db.room.findMany({ where: { isActive: true }, orderBy: { roomNumber: "asc" },
      select: { roomNumber: true, tablet: { select: { lastSeen: true, codeUntil: true, privacy: true } },
        wakeUpCall: { select: { at: true, setBy: true, snoozedUntil: true, answeredAt: true } },
        tvs: { orderBy: { createdAt: "asc" }, select: { id: true, label: true, pairedAt: true, lastSeen: true, tokenHash: true } },
        requests: { where: { doneAt: null }, select: fields, orderBy: { createdAt: "asc" } } } });
    return rooms.map(({ wakeUpCall, tvs, ...room }) => ({ ...room, wakeUp: wakeUpCall,
      tvs: tvs.map(({ tokenHash, ...tv }) => ({ ...tv, pending: tokenHash === null })) }));
  });
  app.post("/api/ops/tablets/:room/code", { preHandler: requirePermission("tablets.manage") }, async (req, reply) => {
    const roomNumber = (req.params as { room: string }).room;
    const room = await db.room.findUnique({ where: { roomNumber } });
    if (!room?.isActive) return reply.notFound("Room unavailable.");
    const code = randomBytes(6).toString("hex").toUpperCase();
    const codeUntil = new Date(Date.now() + 600_000);
    const values = { codeHash: hash(code), codeUntil };
    await db.roomTablet.upsert({ where: { roomId: room.id }, create: { roomId: room.id, ...values }, update: values });
    reply.header("Cache-Control", "no-store");
    return { code, codeUntil };
  });
  app.delete("/api/ops/tablets/:room", { preHandler: requirePermission("tablets.manage") }, async (req, reply) => {
    const roomNumber = (req.params as { room: string }).room;
    await db.roomTablet.updateMany({ where: { room: { roomNumber } },
      data: { tokenHash: null, lastSeen: null, codeHash: null, codeUntil: null } });
    return reply.code(204).send();
  });
  app.post("/api/ops/room-requests/:id/complete", { preHandler: requirePermission("guests.manage") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const result = await db.roomRequest.updateMany({ where: { id, doneAt: null }, data: { doneAt: new Date() } });
    if (!result.count) return reply.conflict("Request already closed.");
    return reply.code(204).send();
  });

  app.post("/api/tablet/enroll", async (req, reply) => {
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel tablet network.");
    if (attempts.blocked(req.ip)) return reply.tooManyRequests("Try again in a minute.");
    const parsed = z.object({ code: z.string().regex(/^[0-9A-F]{12}$/) }).strict().safeParse(req.body);
    const token = randomBytes(32).toString("hex");
    const result = parsed.success && await db.roomTablet.updateMany({
      where: { codeHash: hash(parsed.data.code), codeUntil: { gt: new Date() }, room: { isActive: true } },
      data: { codeHash: null, codeUntil: null, tokenHash: hash(token), lastSeen: new Date() },
    });
    if (!result || !result.count) {
      attempts.fail(req.ip);
      return reply.badRequest("The setup code is invalid, used or expired.");
    }
    reply.header("Cache-Control", "no-store");
    reply.header("Set-Cookie", "hotelTablet=" + token + "; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=31536000");
    return reply.code(204).send();
  });

  app.get("/api/tablet", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel tablet network.");
    const tokenHash = tokenFor(req);
    const tablet = await db.roomTablet.findUnique({ where: { tokenHash }, include: { room: true } });
    if (!tablet?.room.isActive) return reply.unauthorized("Set up this iPad.");
    const { room } = tablet;
    if (!tablet.lastSeen || Date.now() - tablet.lastSeen.getTime() > 60_000) {
      await db.roomTablet.updateMany({ where: { tokenHash }, data: { lastSeen: new Date() } });
    }
    const hotel = await readHotel();
    const base = { hotel: hotel?.hotelName || "Hotel", room: room.roomNumber, image: hotel?.heroImageUrl || hotel?.backgroundImageUrl };
    if (!occupied(room)) return { ...base, stay: null };
    const [hardware, [policy, info, menus, services, announcements, channels], requests, options] = await Promise.all([
      controls.snapshot(room.roomNumber), readCatalog(),
      db.roomRequest.findMany({ where: { roomId: room.id }, select: fields, orderBy: { createdAt: "desc" }, take: 30 }),
      db.requestOption.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { title: "asc" }], select: { title: true } }),
    ]);
    const current = await db.roomTablet.findUnique({ where: { tokenHash }, include: { room: {include:{publication:{select:roomMedia},wakeUpCall:{select:{at:true,snoozedUntil:true,answeredAt:true}}}} } });
    if (!current || current.stay !== tablet.stay || !occupied(current.room)) return { ...base, stay: null };
    const pub = current.room.publication;
    const features = mediaPolicy(pub,policy);
    const allowed = pub?.lineup ? new Set(pub.lineup.channelIds) : null;
    const weather = info.weather?.now;
    const ssid = process.env.TABLET_WIFI_SSID;
    return { ...base, stay: tablet.stay, guest: room.guestDisplayName, privacy: current.privacy, wakeAt: ring(current.room.wakeUpCall),
      requests, requestOptions: options.map(o => o.title), hardware, menus, services, features,
      channels: channels.filter(c => (!allowed || allowed.has(c.id)) && (c.kind === "TV" ? features.tv : features.radio)).map(({id,...c})=>c),
      announcements, routines: routines.parse(current.routines),
      weather: weather ? Math.round(weather.temp) + (info.units === "fahrenheit" ? "°F" : "°C") + " · " + weather.text : hotel?.weatherDisplay,
      attribution: info.attribution, flights: info.flights?.departures.slice(0, 8),
      wifi: ssid ? { ssid, password: process.env.TABLET_WIFI_PASSWORD || "" } : null,
      pairingHost: features.cast ? hotel?.pairingSiteHost : null, pairingCode: features.cast && room.pairingCodeUntil > new Date() ? room.pairingCode : null };
  });

  app.post("/api/tablet/actions", async (req, reply) => {
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel tablet network.");
    const parsed = action.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Invalid room action.");
    const tokenHash = tokenFor(req);
    const { stay, command } = parsed.data;
    if (commands.blocked(tokenHash)) return reply.tooManyRequests("Please wait before trying again.");
    commands.fail(tokenHash);
    try {
      return await db.$transaction(async tx => {
        // Serialize dispatch with checkout, replacement, and revocation.
        const rows = await tx.$queryRaw<{ roomId: string }[]>`SELECT t."roomId" FROM "Room" r JOIN "RoomTablet" t
          ON r.id=t."roomId" WHERE t."tokenHash"=${tokenHash} AND t.stay=${stay} FOR UPDATE OF r,t`;
        if (!rows.length) return reply.forbidden("This stay has ended.");
        const { roomId } = rows[0];
        const room = await tx.room.findUniqueOrThrow({ where: { id: roomId },include:{publication:{select:roomMedia}} });
        if (!occupied(room)) return reply.forbidden("Check-in required.");
        switch (command.type) {
          case "routine": {
            const saved = await tx.roomTablet.findUniqueOrThrow({ where: { roomId }, select: { routines: true } });
            const next = routines.parse(saved.routines);
            if (command.settings) next[command.slot] = command.settings;
            else delete next[command.slot];
            await tx.roomTablet.update({ where: { roomId }, data: { routines: next } });
            break;
          }
          case "privacy":
            await tx.roomTablet.update({ where: { roomId }, data: { privacy: command.value } });
            break;
          case "alarm": {
            const now = new Date();
            const wakeAt = command.at ? new Date(command.at) : null;
            if (wakeAt && !validWakeTime(wakeAt, now)) return reply.badRequest("Choose a time within the next day.");
            await setWake(tx, roomId, wakeAt, "ipad", now);
            break;
          }
          case "request":
            if (!await tx.requestOption.findFirst({ where: { title: command.title, isActive: true } })) {
              return reply.badRequest("Request unavailable.");
            }
            if (await tx.roomRequest.count({ where: { roomId, doneAt: null } }) >= 10) return reply.conflict("Too many open requests.");
            await tx.roomRequest.createMany({ data: [{ roomId, title: command.title, source: "ipad" }], skipDuplicates: true });
            break;
          case "cancel": {
            const result = await tx.roomRequest.deleteMany({ where: { roomId, id: command.id, doneAt: null } });
            if (!result.count) return reply.conflict("This request is no longer pending.");
            break;
          }
          default:
            if (command.type === "channel") {
              const features = mediaPolicy(room.publication,await readPolicy(tx));
              const c = await tx.iptvChannel.findUnique({ where: { number: command.number } });
              if (!c?.isActive || (room.publication?.lineup && !room.publication.lineup.channelIds.includes(c.id)) || !(c.kind === "TV" ? features.tv : features.radio)) {
                return reply.badRequest("Channel unavailable.");
              }
            }
            if (!await controls.send(room.roomNumber, command)) return reply.conflict("Control unavailable in this room.");
        }
        return { ok: true };
      });
    } catch {
      return reply.serviceUnavailable("Could not confirm the change. Check the room and try again.");
    }
  });
  return controls;
}
