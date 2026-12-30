import { randomBytes, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { PrismaClient, Room } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AttemptLimiter } from "../attempt-limiter.js";
import { requirePermission } from "../auth.js";
import { fromGuestWifi } from "../guest-network.js";
import { hashPassword, verifyPassword } from "../passwords.js";
import { zodMessage } from "../zod-message.js";
import { occupied } from "./occupied.js";
import { minibarView, orderCommand, recordMinibar, refillMinibar, type Money } from "./orders.js";
import { roomTvFor } from "./token.js";

const STATES = ["CLEAN", "INSPECTED", "DIRTY"] as const;
type Cleaning = (typeof STATES)[number];
const OPEN_MS = 10 * 60_000, MB = 1_000_000;
/** One block sent over and over. It can't be made smaller on the way, and making it once costs the server nothing during a test. */
const NOISE = randomBytes(256 * 1024), SPEED_BYTES = 40 * MB;

/** Null until housekeeping used it for this room. After a guest left, and each morning of a stay, the room is to be cleaned again. */
export function cleaningOf(room: Room, now: Date): Cleaning | null {
  if (!room.cleaning || !room.cleaningAt) return null;
  // A guest whose time is up may still be on record, and slept here after the room was last cleaned.
  const slept = !!room.guestDeparture && !!(room.guestDisplayName || room.reservationId) && room.cleaningAt < room.guestDeparture;
  const fresh = occupied(room) ? room.cleaningAt.getTime() >= new Date(now).setHours(0, 0, 0, 0) : room.cleaningStay === room.stayId && !slept;
  return fresh ? (room.cleaning as Cleaning) : "DIRTY";
}
const CODE: Record<Cleaning, number> = { DIRTY: 1, CLEAN: 3, INSPECTED: 5 };

/** Who may say what was done in a room: staff in the console, and housekeepers on the room's own TV with their code. */
export function registerHousekeeping(app: FastifyInstance, db: PrismaClient, money: () => Promise<Money>, pms: (s: { room: string; code: number; by: string }) => Promise<boolean | null>, now: () => number = Date.now) {
  const desk = { preHandler: requirePermission("guests.manage") }, id = (req: { params: unknown }) => (req.params as { id: string }).id;
  const say = (room: { id: string; stayId: string }, cleaning: Cleaning, by: string) => db.room.updateMany({ where: { id: room.id }, data: { cleaning, cleaningAt: new Date(now()), cleaningBy: by, cleaningStay: room.stayId, cleaningTold: false } });

  app.get("/api/ops/housekeeping", desk, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const at = new Date(now());
    const [rooms, people, refill] = await Promise.all([db.room.findMany({ where: { isActive: true, meeting: false }, orderBy: { roomNumber: "asc" } }), db.housekeeper.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
      db.roomOrder.groupBy({ by: ["roomId"], where: { minibar: true, refilledAt: null }, _count: true })]);
    return { people, rooms: rooms.map((r) => { const state = cleaningOf(r, at); return { room: r.roomNumber, occupied: occupied(r), leaves: occupied(r) && !!r.guestDeparture && r.guestDeparture.toDateString() === at.toDateString(),
      state, at: state && state === r.cleaning ? r.cleaningAt : null, by: state && state === r.cleaning ? r.cleaningBy : null, refill: refill.find((x) => x.roomId === r.id)?._count ?? 0 }; }) };
  });
  app.post("/api/ops/housekeeping/:room", desk, async (req, reply) => {
    const b = z.strictObject({ state: z.enum(STATES) }).safeParse(req.body);
    if (!b.success) return reply.badRequest("Choose clean, inspected or to be cleaned.");
    const room = await db.room.findUnique({ where: { roomNumber: (req.params as { room: string }).room } });
    if (!room?.isActive) return reply.notFound("This room isn’t in use.");
    await say(room, b.data.state, req.account!.username);
    return reply.code(204).send();
  });

  const person = z.strictObject({ name: z.string().trim().min(1, "Enter a name").max(40), pin: z.string().regex(/^\d{6}$/, "Use a code of 6 digits") });
  /** Every code is tried, so two people never share one and the record says who it was. */
  const whose = async (pin: string) => { for (const p of await db.housekeeper.findMany()) if (await verifyPassword(pin, p.pinHash)) return p; return null; };
  app.post("/api/ops/housekeepers", desk, async (req, reply) => {
    const b = person.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (/^(\d)\1+$|^(012345|123456|654321|543210)$/.test(b.data.pin)) return reply.badRequest("That code is too easy to guess.");
    if (await db.housekeeper.count() >= 50) return reply.conflict("Fifty people is the most.");
    if (await whose(b.data.pin)) return reply.conflict("Choose another code.");
    try { return reply.code(201).send({ id: (await db.housekeeper.create({ data: { name: b.data.name, pinHash: await hashPassword(b.data.pin) } })).id }); }
    catch (e) { if ((e as { code?: string }).code === "P2002") return reply.conflict("That name is already in the list."); throw e; }
  });
  app.delete("/api/ops/housekeepers/:id", desk, async (req, reply) => {
    await db.housekeeper.deleteMany({ where: { id: id(req) } });
    for (const [t, s] of signedIn) if (s.id === id(req)) signedIn.delete(t);
    return reply.code(204).send();
  });

  // On the room's TV. In memory: a restart only means typing the code again.
  const signedIn = new Map<string, { id: string; name: string; tv: string; until: number }>(), tries = new AttemptLimiter(5, 15 * 60_000), everyone = new AttemptLimiter(30, 15 * 60_000), checking = new Set<string>();
  const roomNow = async (roomId: string) => {
    const room = await db.room.findUniqueOrThrow({ where: { id: roomId } }), bar = await minibarView(db, room.roomNumber);
    return { room: room.roomNumber, occupied: occupied(room), state: cleaningOf(room, new Date(now())), currency: (await money()).currency, items: bar.items, refill: bar.refill };
  };
  app.post("/api/tv/housekeeping/enter", { bodyLimit: 256 }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    const b = z.strictObject({ pin: z.string().regex(/^\d{4,6}$/) }).safeParse(req.body), found = await roomTvFor(db, req);
    if (!found) return reply.unauthorized("Set up this TV.");
    // One check at a time for each TV, so codes sent together can't slip past the limit.
    if (tries.blocked(found.tv.id) || everyone.blocked("all") || checking.has(found.tv.id)) return reply.tooManyRequests("Too many tries. Wait 15 minutes, or call the front desk.");
    checking.add(found.tv.id);
    try {
      const p = b.success ? await whose(b.data.pin) : null;
      if (!p) { tries.fail(found.tv.id); everyone.fail("all"); return reply.forbidden("That code isn’t right."); }
      for (const [t, s] of signedIn) if (s.until <= now()) signedIn.delete(t);
      const token = randomUUID();
      signedIn.set(token, { id: p.id, name: p.name, tv: found.tv.id, until: now() + OPEN_MS });
      return { token, name: p.name, ...(await roomNow(found.room.id)) };
    } finally { checking.delete(found.tv.id); }
  });
  const command = z.discriminatedUnion("type", [z.strictObject({ type: z.literal("state"), state: z.enum(STATES) }), z.strictObject({ type: z.literal("refilled"), until: z.string().datetime() }),
    z.strictObject({ type: z.literal("minibar"), lines: orderCommand.shape.lines }), z.strictObject({ type: z.literal("leave") })]);
  app.post("/api/tv/housekeeping", { bodyLimit: 4096 }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    const b = z.strictObject({ token: z.string().max(80), command }).safeParse(req.body), found = await roomTvFor(db, req);
    if (!found) return reply.unauthorized("Set up this TV.");
    if (!b.success) return reply.badRequest("Choose what was done.");
    const who = signedIn.get(b.data.token), { command: c } = b.data;
    if (!who || who.tv !== found.tv.id || who.until <= now()) return reply.forbidden("Enter your code again.");
    if (c.type === "leave") { signedIn.delete(b.data.token); return { ok: true }; }
    who.until = now() + OPEN_MS;
    let refused: string | null = null;
    if (c.type === "state") await say(found.room, c.state, who.name);
    else if (c.type === "refilled") refused = await refillMinibar(db, found.room.roomNumber, new Date(c.until)) ? null : "Someone already refilled this room.";
    else refused = await recordMinibar(db, found.room.roomNumber, c.lines, who.name, await money(), new Date(now()));
    return refused ? reply.conflict(refused) : roomNow(found.room.id);
  });

  // How fast this TV gets data from this server. A few at a time, so testing never slows films and Live TV.
  const testing = new Set<string>(), often = new AttemptLimiter(6, 10 * 60_000);
  app.get("/api/tv/speed", async (req, reply) => {
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    const found = await roomTvFor(db, req);
    if (!found) return reply.unauthorized("Set up this TV.");
    if (testing.has(found.tv.id) || testing.size >= 3 || often.blocked(found.tv.id)) return reply.tooManyRequests("Other TVs are being tested. Try again in a minute.");
    often.fail(found.tv.id); testing.add(found.tv.id);
    let left = SPEED_BYTES;
    const body = new Readable({ highWaterMark: NOISE.length, read() { if (left <= 0) return void this.push(null); const part = NOISE.subarray(0, Math.min(left, NOISE.length)); left -= part.length; this.push(part); } });
    reply.raw.once("close", () => { testing.delete(found.tv.id); body.destroy(); });
    return reply.headers({ "Cache-Control": "no-store", "Content-Length": SPEED_BYTES, "X-Accel-Buffering": "no" }).type("application/octet-stream").send(body);
  });
  app.post("/api/tv/speed", { bodyLimit: 256 }, async (req, reply) => {
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    const b = z.strictObject({ mbps: z.number().positive().max(100_000) }).safeParse(req.body), found = await roomTvFor(db, req);
    if (!found) return reply.unauthorized("Set up this TV.");
    if (!b.success) return reply.badRequest("Invalid result.");
    await db.roomTv.updateMany({ where: { id: found.tv.id }, data: { speedMbps: Math.round(b.data.mbps * 10) / 10, speedAt: new Date(now()) } });
    return reply.code(204).send();
  });

  /** Tells the property system what it hasn't heard. It never answers, so only a lost connection is tried again. */
  async function tell() {
    for (const r of await db.room.findMany({ where: { cleaningTold: false, NOT: { cleaning: null }, isActive: true }, take: 200 })) {
      const state = cleaningOf(r, new Date(now()));
      // An older answer no longer describes the room. The property system knows about the check-out itself.
      const sent = state !== r.cleaning ? true : await pms({ room: r.roomNumber, code: CODE[state as Cleaning] + (occupied(r) ? 1 : 0), by: (r.cleaningBy ?? "").replace(/[^\w .-]/g, "").slice(0, 20) });
      if (sent === false) return;
      await db.room.updateMany({ where: { id: r.id, cleaningAt: r.cleaningAt }, data: { cleaningTold: true } });
    }
  }
  let busy: Promise<void> | null = null;
  const round = () => (busy ??= tell().finally(() => { busy = null; }));
  return { round, start() { const timer = setInterval(() => void round().catch((error: unknown) => app.log.warn({ error: (error as Error).name }, "Room status could not be sent to the property system")), 20_000); timer.unref(); app.addHook("onClose", async () => clearInterval(timer)); } };
}
