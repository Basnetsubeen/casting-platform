import { randomBytes } from "node:crypto";
import type { PrismaClient, Room } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { AttemptLimiter } from "../attempt-limiter.js";
import { requireAnyPermission, requirePermission } from "../auth.js";
import { fromGuestWifi } from "../guest-network.js";
import { idOf } from "../params.js";
import { guestTimes, roomBookings } from "./bookings.js";
import { guestCommand, lockStay, roomRequests, runGuestCommand } from "./guest-commands.js";
import { hotelName, textsFor } from "./guest-texts.js";
import { occupied } from "./occupied.js";
import { openMenus, roomOrders, type Money } from "./orders.js";
import { roomTvFor } from "./token.js";

const ID = "room-phone", SCOPE = "room:phone";
const settings = z.strictObject({ on: z.boolean() });
const command = z.strictObject({ command: guestCommand });
/** A scanned code works this long. The TV shows a new one halfway, so the one on screen always has time left. */
const CODE_MS = 10 * 60_000;
type Claim = { scope: typeof SCOPE; room: string; stay: string };
const AGAIN = "Scan the code on your room TV again.", OFF = "Ordering from a phone is off. Please use the room TV.";

/**
 * The guest's own phone, for orders and requests. Guest Wi-Fi doesn't prove which room a phone is in, and neither does a room number:
 * being able to see that room's TV does. The TV shows a short-lived code, and the phone swaps it for a token that ends with the stay.
 */
export function registerRoomPhone(app: FastifyInstance, db: PrismaClient, money: () => Promise<Money>, now: () => number = Date.now) {
  // shortcut: kept in memory, so a restart only makes the TV show a new code; move to the database when a hotel runs two backends.
  const codes = new Map<string, Omit<Claim, "scope"> & { until: number }>();
  const guesses = new AttemptLimiter(10, 10 * 60_000), commands = new AttemptLimiter(30, 60_000);
  const on = async () => settings.safeParse((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload).data?.on === true;
  const current = (c: Omit<Claim, "scope">) => db.room.findFirst({ where: { id: c.room, stayId: c.stay } }).then((r) => (r && occupied(r) ? r : null));

  app.get("/api/ops/orders/phone", { preHandler: requireAnyPermission("guests.manage", "config.manage") }, async () => ({ on: await on() }));
  app.put("/api/ops/orders/phone", { preHandler: requirePermission("config.manage") }, async (req, reply) => {
    const body = settings.safeParse(req.body);
    if (!body.success) return reply.badRequest("Choose on or off.");
    await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload: body.data }, update: { payload: body.data } });
    return reply.code(204).send();
  });

  app.get("/api/tv/room/phone", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    const found = await roomTvFor(db, req);
    if (!found) return reply.unauthorized("Set up this TV.");
    if (!await on()) return { on: false };
    const { room, tv } = found;
    if (tv.resetId || !occupied(room)) return { on: true, code: null };
    for (const [code, c] of codes) if (c.until <= now() || (c.room === room.id && c.stay !== room.stayId)) codes.delete(code);
    let code = [...codes].find(([, c]) => c.room === room.id && c.until - now() > CODE_MS / 2)?.[0];
    if (!code) codes.set(code = randomBytes(16).toString("base64url"), { room: room.id, stay: room.stayId, until: now() + CODE_MS });
    return { on: true, code };
  });

  app.post("/api/room-phone/join", { bodyLimit: 512 }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const body = z.strictObject({ code: z.string().length(22) }).safeParse(req.body);
    if (!body.success) return reply.badRequest(AGAIN);
    if (guesses.blocked(req.ip)) return reply.tooManyRequests("Too many tries. Wait a few minutes and scan the TV code again.");
    if (!await on()) return reply.forbidden(OFF);
    const c = codes.get(body.data.code);
    if (!c || c.until <= now() || !await current(c)) { guesses.fail(req.ip); return reply.unauthorized(AGAIN); }
    return { token: app.jwt.sign({ scope: SCOPE, room: c.room, stay: c.stay } satisfies Claim, { expiresIn: "24h" }) };
  });

  /** The room this phone joined, while the same guest is in it. */
  async function roomOf(req: FastifyRequest): Promise<Room | null> {
    let claim: Partial<Claim>;
    try { claim = await req.jwtVerify<Partial<Claim>>(); } catch { return null; }
    return claim.scope === SCOPE && claim.room && claim.stay ? current({ room: claim.room, stay: claim.stay }) : null;
  }

  app.get("/api/room-phone", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!await on()) return reply.forbidden(OFF);
    const room = await roomOf(req);
    if (!room) return reply.unauthorized(AGAIN);
    const at = new Date(now());
    const [menus, orders, [options, requests], cash, texts, booking] = await Promise.all([openMenus(db, at), roomOrders(db, room, at), roomRequests(db, room.id, at), money(), textsFor(app, db, room), roomBookings(db, room, at)]);
    return { room: room.roomNumber, occupied: true, menus, orders, options, requests, texts, ...booking, currency: cash.currency };
  });
  app.get("/api/room-phone/times/:id", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!await on()) return reply.forbidden(OFF);
    const room = await roomOf(req);
    if (!room) return reply.unauthorized(AGAIN);
    return await guestTimes(db, room, idOf(req), new Date(now())) ?? reply.notFound("This can't be booked right now.");
  });

  /** The room, when it may have texts. Otherwise the refusal was sent. */
  async function texting(req: FastifyRequest, reply: FastifyReply) {
    if (!await on()) { await reply.forbidden(OFF); return null; }
    const room = await roomOf(req);
    if (!room) { await reply.unauthorized(AGAIN); return null; }
    if (!await textsFor(app, db, room)) { await reply.forbidden("Texts are off. Please use the room TV."); return null; }
    return room;
  }
  const device = (room: Room) => "room:" + room.id + ":" + room.stayId;
  app.post("/api/room-phone/texts", { bodyLimit: 512 }, async (req, reply) => {
    const body = z.strictObject({ country: z.string().length(2), number: z.string().max(40) }).safeParse(req.body);
    if (!body.success) return reply.badRequest("Enter your mobile number.");
    const room = await texting(req, reply);
    if (!room) return reply;
    const hotel = await hotelName(db);
    const refused = await app.texts!.ask(device(room), body.data.country, body.data.number, (code) => `${code} is your code to get messages from ${hotel} as texts. It works for 10 minutes. If you did not ask for it, ignore this text.`);
    return refused ? reply.code(refused.status).send({ statusCode: refused.status, message: refused.message }) : reply.code(204).send();
  });
  app.post("/api/room-phone/texts/code", { bodyLimit: 512 }, async (req, reply) => {
    const body = z.strictObject({ code: z.string().regex(/^\d{6}$/) }).safeParse(req.body);
    if (!body.success) return reply.badRequest("Enter the six digits from the text.");
    const room = await texting(req, reply);
    if (!room) return reply;
    const number = app.texts!.check(device(room), body.data.code);
    if (!number) return reply.badRequest("That code isn't right, or it has run out. Check the text, or ask for another.");
    const row = { stayId: room.stayId, number, since: new Date() };
    await db.guestText.upsert({ where: { roomId: room.id }, create: { roomId: room.id, ...row }, update: row });
    return reply.code(204).send();
  });
  app.delete("/api/room-phone/texts", async (req, reply) => {
    const room = await roomOf(req);
    if (!room) return reply.unauthorized(AGAIN);
    await db.guestText.deleteMany({ where: { roomId: room.id, stayId: room.stayId } });
    return reply.code(204).send();
  });

  app.post("/api/room-phone/actions", { bodyLimit: 8192 }, async (req, reply) => {
    if (!await on()) return reply.forbidden(OFF);
    const room = await roomOf(req);
    if (!room) return reply.unauthorized(AGAIN);
    const body = command.safeParse(req.body);
    if (!body.success) return reply.badRequest("Invalid room action.");
    if (commands.blocked(room.id)) return reply.tooManyRequests("Please wait before trying again.");
    commands.fail(room.id);
    const cash = await money();
    const refused = await db.$transaction(async (tx) => {
      const locked = await lockStay(tx, room.id, room.stayId);
      return "message" in locked ? locked : runGuestCommand(tx, locked, "phone", body.data.command, cash, new Date(now()));
    }).catch((err: unknown) => {
      req.log.error({ err }, "room phone action failed");
      return { status: 503, message: "Could not confirm the change. Check the room and try again." };
    });
    return refused ? reply.code(refused.status).send({ message: refused.message }) : { ok: true };
  });
}
