import { sha256 as hash } from "./sha256.js";
import { pendingScreens } from "./guest-services/turnover.js";
import {mediaPolicy,roomMedia} from "./fleet/editions.js";
import { show } from "./campaigns.js";
import { readPolicy } from "./fleet/execute.js";
import { sharedRead } from "./tablet-catalog.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { PrismaClient, Room } from "@prisma/client";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AttemptLimiter } from "./attempt-limiter.js";
import { requirePermission } from "./auth.js";
import { fromGuestWifi } from "./guest-network.js";
import { languageOf } from "./guest-services/language.js";
import { occupied } from "./guest-services/occupied.js";
import { idOf } from "./params.js";
import { bookCommand, bookFor, cancelBooking, guestTimes, roomBookings, takeBookingBack } from "./guest-services/bookings.js";
import { cancelOrder, isOpen, orderCommand, placeOrder, roomOrders, takeBack, type Money } from "./guest-services/orders.js";
import { setWake, validWakeTime } from "./guest-services/wake.js";
import { TV_LANGUAGES } from "./tv/schema.js";
import { control, roomControls, scene, temperature } from "./room-controls.js";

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
  orderCommand,
  cancelOrder,
  bookCommand,
  cancelBooking,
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
const SETUP_ID = "tablet-setup";
const serial = z.string().max(80).transform((s) => s.replace(/\s+/g, "").toUpperCase()).pipe(z.string().regex(/^[A-Z0-9]{8,20}$/, "Enter the iPad's serial number"));
const expectedTablet = z.object({ roomNumber: z.string().trim().min(1, "Enter a room").max(20), serial }).strict();
const label = z.string().trim().max(60).regex(/^[A-Za-z0-9 ,.()_-]*$/);
const claim = z.object({ key: z.string().min(1).max(64), serial, model: label.optional(), system: label.optional() }).strict();
const noSetup = { serial: null, setupUntil: null, model: null, system: null };
const cookie = (token: string) => "hotelTablet=" + token + "; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=31536000";
const fields = { id: true, title: true, note: true, createdAt: true, doneAt: true };
const tokenFor = (req: FastifyRequest) => {
  const value = req.headers.cookie?.match(/(?:^|; *)hotelTablet=([a-f0-9]{64})(?:;|$)/)?.[1];
  return value ? hash(value) : "invalid";
};

export function registerTablets(app: FastifyInstance, db: PrismaClient, money: () => Promise<Money> = async () => ({ currency: "USD", posts: false }), calls: (room: Room) => Promise<unknown> = async () => null) {
  const controls = roomControls(process.env, app.experience);
  const attempts = new AttemptLimiter(12, 60_000);
  const commands = new AttemptLimiter(60, 60_000);
  const readHotel = sharedRead(async () => db.hotelLandingPage.findFirst({ select: { hotelName: true, heroImageUrl: true,
      backgroundImageUrl: true, weatherDisplay: true, pairingSiteHost: true } }));
  /** What the room's TV speaks, so an iPad beside it says the same. Never a reason for the iPad to stop working. */
  const readClasses = sharedRead(async () => db.tvClass.findMany({ select: { id: true, isDefault: true, published: true } }));
  const spoken = async (tvClassId: string | null) => {
    const live = (await readClasses().catch(() => [])).filter((c) => c.published), own = live.find((c) => c.id === tvClassId) ?? live.find((c) => c.isDefault);
    return (own?.published as { language?: string } | undefined)?.language;
  };
  const readCatalog = sharedRead(async () => {
    return Promise.all([
      readPolicy(db), app.localInfo.snapshot(),
      db.hotelMenu.findMany({ where: { isActive: true }, orderBy: { sortOrder: "asc" },
        select: { name: true, category: true, ordering: true, minibar: true, opensAt: true, closesAt: true, readyMinutes: true, items: { where: { isAvailable: true }, orderBy: { sortOrder: "asc" },
          select: { id: true, name: true, price: true, priceCents: true, description: true } } } }),
      db.hotelService.findMany({ where: { isActive: true }, orderBy: { sortOrder: "asc" },
        select: { name: true, description: true, phoneNumber: true, hours: true } }),
      db.announcement.findMany({ where: { isActive: true } }), db.guestGroup.findMany({ select: { id: true, stays: true } }),
      db.iptvChannel.findMany({ where: { isActive: true }, select: { id:true, number: true, name: true, kind: true }, orderBy: { number: "asc" } }),
    ] as const);
  });

  app.get("/api/ops/tablets", { preHandler: requirePermission("guests.manage") }, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const rooms = await db.room.findMany({ where: { isActive: true }, orderBy: { roomNumber: "asc" },
      select: { roomNumber: true, tablet: { select: { lastSeen: true, codeUntil: true, privacy: true, serial: true, setupUntil: true, model: true, system: true } },
        wakeUpCall: { select: { at: true, setBy: true, snoozedUntil: true, answeredAt: true } },
        tvs: { orderBy: { createdAt: "asc" }, select: { id: true, label: true, pairedAt: true, lastSeen: true, tokenHash: true, speedMbps: true, speedAt: true } },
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
  // One key per hotel, given to its iPads by device management. A new key stops the old one.
  app.post("/api/ops/tablets/setup-key", { preHandler: requirePermission("tablets.manage") }, async (_req, reply) => {
    const key = randomBytes(24).toString("base64url");
    const payload = { hash: hash(key) };
    await db.siteConfig.upsert({ where: { id: SETUP_ID }, create: { id: SETUP_ID, payload }, update: { payload } });
    reply.header("Cache-Control", "no-store");
    return { key };
  });
  app.post("/api/ops/tablets/expected", { preHandler: requirePermission("tablets.manage") }, async (req, reply) => {
    const parsed = z.object({ items: z.array(z.unknown()).min(1).max(1000) }).strict().safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Add at least one iPad.");
    const errors: { row: number; message: string }[] = [];
    let added = 0;
    for (const [i, item] of parsed.data.items.entries()) {
      const fail = (message: string) => void errors.push({ row: i + 1, message });
      const v = expectedTablet.safeParse(item);
      if (!v.success) { fail(v.error.issues[0].message); continue; }
      const { roomNumber, serial } = v.data;
      const taken = await db.roomTablet.findFirst({ where: { serial, room: { roomNumber: { not: roomNumber } } }, select: { room: { select: { roomNumber: true } } } });
      if (taken) { fail(`Already entered for room ${taken.room.roomNumber}.`); continue; }
      const room = await db.room.findUnique({ where: { roomNumber } });
      if (!room?.isActive) { fail(`Room ${roomNumber} doesn't exist. Add it under Guests and rooms first.`); continue; }
      // The room's current iPad keeps working until the new one claims the room.
      const values = { serial, setupUntil: new Date(Date.now() + 30 * 86_400_000) };
      await db.roomTablet.upsert({ where: { roomId: room.id }, create: { roomId: room.id, ...values }, update: values });
      added++;
    }
    return { added, errors };
  });
  app.delete("/api/ops/tablets/:room/expected", { preHandler: requirePermission("tablets.manage") }, async (req, reply) => {
    const roomNumber = (req.params as { room: string }).room;
    await db.roomTablet.updateMany({ where: { room: { roomNumber }, setupUntil: { not: null } }, data: { serial: null, setupUntil: null } });
    return reply.code(204).send();
  });
  app.delete("/api/ops/tablets/:room", { preHandler: requirePermission("tablets.manage") }, async (req, reply) => {
    const roomNumber = (req.params as { room: string }).room;
    await db.roomTablet.updateMany({ where: { room: { roomNumber } },
      data: { tokenHash: null, lastSeen: null, codeHash: null, codeUntil: null, ...noSetup } });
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
      data: { codeHash: null, codeUntil: null, tokenHash: hash(token), lastSeen: new Date(), ...noSetup },
    });
    if (!result || !result.count) {
      attempts.fail(req.ip);
      return reply.badRequest("The setup code is invalid, used or expired.");
    }
    reply.header("Cache-Control", "no-store");
    reply.header("Set-Cookie", cookie(token));
    return reply.code(204).send();
  });

  app.post("/api/tablet/setup", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel tablet network.");
    if (attempts.blocked(req.ip)) return reply.tooManyRequests("Try again in a minute.");
    const parsed = claim.safeParse(req.body);
    const saved = parsed.success && z.object({ hash: z.string().length(64) }).safeParse((await db.siteConfig.findUnique({ where: { id: SETUP_ID } }))?.payload);
    if (!parsed.success || !saved || !saved.success || !timingSafeEqual(Buffer.from(hash(parsed.data.key)), Buffer.from(saved.data.hash))) {
      attempts.fail(req.ip);
      return reply.forbidden("This iPad's setup key isn't valid.");
    }
    const token = randomBytes(32).toString("hex");
    const { model, system } = parsed.data;
    const { count } = await db.roomTablet.updateMany({
      where: { serial: parsed.data.serial, setupUntil: { gt: new Date() }, room: { isActive: true } },
      data: { setupUntil: null, codeHash: null, codeUntil: null, tokenHash: hash(token), lastSeen: new Date(), model: model ?? null, system: system ?? null },
    });
    if (!count) return reply.notFound("This iPad isn't waiting for a room.");
    reply.header("Set-Cookie", cookie(token));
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
    const base = { hotel: hotel?.hotelName || "Hotel", room: room.roomNumber, image: hotel?.heroImageUrl || hotel?.backgroundImageUrl, language: await spoken(room.tvClassId) };
    if (!occupied(room)) return { ...base, stay: null };
    const [hardware, [policy, info, menus, services, announcements, groups, channels], requests, options, orders, cash, phone, booking] = await Promise.all([
      controls.snapshot(room.roomNumber), readCatalog(),
      db.roomRequest.findMany({ where: { roomId: room.id }, select: fields, orderBy: { createdAt: "desc" }, take: 30 }),
      db.requestOption.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { title: "asc" }], select: { title: true } }),
      roomOrders(db, room, new Date()), money(), calls(room), roomBookings(db, room, new Date()),
    ]);
    const current = await db.roomTablet.findUnique({ where: { tokenHash }, include: { room: {include:{tvs:pendingScreens,publication:{select:roomMedia},wakeUpCall:{select:{at:true,snoozedUntil:true,answeredAt:true}}}} } });
    if (!current || current.stay !== tablet.stay || !occupied(current.room)) return { ...base, stay: null };
    const pub = current.room.publication;
    const features = mediaPolicy(pub,policy);
    const allowed = pub?.lineup ? new Set(pub.lineup.channelIds) : null;
    const weather = info.weather?.now;
    const ssid = process.env.TABLET_WIFI_SSID;
    return { ...base, language: TV_LANGUAGES.find((l) => l === languageOf(room.guestLanguage)) ?? base.language, stay: tablet.stay, guest: room.guestDisplayName, privacy: current.privacy, wakeAt: ring(current.room.wakeUpCall),
      ...booking, requests, requestOptions: options.map(o => o.title), orders, currency: cash.currency, hardware,
      menus: menus.map(m => ({ ...m, open: isOpen(m, new Date()) })), services, features,
      channels: channels.filter(c => (!allowed || allowed.has(c.id)) && (c.kind === "TV" ? features.tv : features.radio)).map(({id,...c})=>c),
      announcements: show(announcements, { roomNumber: room.roomNumber, guest: current.room, groups }, new Date()).map(({ title, message }) => ({ title, message })), routines: routines.parse(current.routines),
      weather: weather ? Math.round(weather.temp) + (info.units === "fahrenheit" ? "°F" : "°C") + " · " + weather.text : hotel?.weatherDisplay,
      attribution: info.attribution, flights: info.flights?.departures.slice(0, 8),
      phone, wifi: ssid ? { ssid, password: process.env.TABLET_WIFI_PASSWORD || "" } : null,
      pairingHost: features.cast ? hotel?.pairingSiteHost : null, pairingCode: features.cast && !current.room.tvs.length && current.room.pairingCodeUntil > new Date() ? current.room.pairingCode : null };
  });

  app.get("/api/tablet/times/:id", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel tablet network.");
    const tablet = await db.roomTablet.findUnique({ where: { tokenHash: tokenFor(req) }, include: { room: true } });
    if (!tablet || !occupied(tablet.room)) return reply.unauthorized("Set up this iPad.");
    return await guestTimes(db, tablet.room, idOf(req), new Date()) ?? reply.notFound("This can't be booked right now.");
  });

  app.post("/api/tablet/actions", async (req, reply) => {
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel tablet network.");
    const parsed = action.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Invalid room action.");
    const tokenHash = tokenFor(req);
    const { stay, command } = parsed.data;
    const cash = command.type === "order" ? await money() : null;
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
          case "order": {
            const refused = await placeOrder(tx, room, "ipad", command, cash!, new Date());
            if (refused) return reply.conflict(refused);
            break;
          }
          case "cancel-order":
            if (!await takeBack(tx, room, command.id, new Date())) return reply.conflict("The kitchen has started this order. Please call the front desk.");
            break;
          case "book": {
            const refused = await bookFor(tx, room, "ipad", command, new Date());
            if (refused) return reply.conflict(refused);
            break;
          }
          case "cancel-booking":
            if (!await takeBookingBack(tx, room, command.id, new Date())) return reply.conflict("This booking can't be cancelled here. Please call the front desk.");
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
            if (!await controls.send(room.roomNumber, command, room.stayId)) return reply.conflict("Control unavailable in this room.");
        }
        return { ok: true };
      });
    } catch {
      return reply.serviceUnavailable("Could not confirm the change. Check the room and try again.");
    }
  });
  return controls;
}
