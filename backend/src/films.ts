import { randomBytes } from "node:crypto";
import type { Film, PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AttemptLimiter } from "./attempt-limiter.js";
import { requirePermission } from "./auth.js";
import { fromGuestWifi } from "./guest-network.js";
import { occupied } from "./guest-services/occupied.js";
import type { Money } from "./guest-services/orders.js";
import { roomTvFor } from "./guest-services/token.js";
import type { PinCheck } from "./iptv/packages.js";
import { sendFile } from "./media/routes.js";
import { zodMessage } from "./zod-message.js";

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** Long enough to finish a film that was started just before the rental ended. */
const TICKET_MS = 6 * HOUR;
const text = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const id = z.string().min(1).max(80);
const filmBody = z.strictObject({
  title: z.string().trim().min(1, "Enter a title").max(120), description: text(1000), genre: z.string().trim().min(1, "Enter a genre").max(40),
  year: z.number().int().min(1890).max(2100).nullish(), minutes: z.number().int().min(1).max(900).nullish(), rating: text(12), language: text(40),
  mediaId: id, posterId: id.nullish(), priceCents: z.number().int().min(0).max(100_000_00), hours: z.number().int().min(1).max(168), locked: z.boolean(), isActive: z.boolean(),
});
/** `priceCents` is only sent when the guest has just agreed to that price. */
const watchBody = z.strictObject({ stay: id, priceCents: z.number().int().min(0).optional(), pin: z.string().regex(/^\d{4,6}$/).optional() });
const placeBody = z.strictObject({ stay: id, seconds: z.number().int().min(0).max(100_000) });
type Ticket = { rental: string; tv: string; ip: string; until: number };

export const filmFiles = (db: PrismaClient) => db.film.findMany({ select: { title: true, mediaId: true, posterId: true } });

/** Films guests rent on the room TV, put on the room bill. What a guest watched is never on the bill, and is forgotten when they leave. */
export function registerFilms(app: FastifyInstance, db: PrismaClient, opts: { dir: string; money: () => Promise<Money>; pin: PinCheck; now?: () => Date }) {
  const now = opts.now ?? (() => new Date()), edit = { preHandler: requirePermission("content.manage") };
  const presses = new AttemptLimiter(20, 60_000), tickets = new Map<string, Ticket>();

  // ---- Console ----
  const problem = async (b: z.infer<typeof filmBody>, own?: string) => {
    const [items, playlists, films] = await Promise.all([app.media.items(), app.media.playlists(), db.film.findMany({ select: { id: true, mediaId: true, title: true } })]);
    const file = items.find((i) => i.id === b.mediaId);
    if (!file?.uploaded || file.type !== "VIDEO") return "Choose an uploaded video.";
    const other = films.find((f) => f.mediaId === b.mediaId && f.id !== own);
    if (other) return `That video is already the film “${other.title}”.`;
    const list = playlists.find((p) => p.itemIds.includes(b.mediaId));
    if (list) return `That video is free to watch in the playlist “${list.name}”. Take it out of there first.`;
    if (b.posterId && !items.some((i) => i.id === b.posterId && i.uploaded && i.type === "IMAGE")) return "Choose an uploaded picture as the poster.";
    return b.locked && !(await opts.pin.isSet()) ? "Set a PIN under Packages before you lock a film." : null;
  };
  app.get("/api/admin/films", edit, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const [films, { currency }, sales, pinSet] = await Promise.all([db.film.findMany({ orderBy: [{ genre: "asc" }, { title: "asc" }] }), opts.money(),
      db.filmRental.groupBy({ by: ["filmId", "currency"], where: { createdAt: { gte: new Date(+now() - 30 * DAY) } }, _count: true, _sum: { priceCents: true } }), opts.pin.isSet()]);
    // Rentals in a currency the hotel no longer uses are counted but not added up.
    return { currency, pinSet, films: films.map((f) => { const mine = sales.filter((s) => s.filmId === f.id);
      return { ...f, rentals: mine.reduce((n, s) => n + s._count, 0), cents: mine.find((s) => s.currency === currency)?._sum.priceCents ?? 0 }; }) };
  });
  app.post("/api/admin/films", edit, async (req, reply) => {
    const body = filmBody.safeParse(req.body);
    if (!body.success) return reply.badRequest(zodMessage(body.error));
    const wrong = await problem(body.data);
    return wrong ? reply.badRequest(wrong) : reply.code(201).send(await db.film.create({ data: body.data }));
  });
  app.put("/api/admin/films/:id", edit, async (req, reply) => {
    const own = (req.params as { id: string }).id, body = filmBody.safeParse(req.body);
    if (!body.success) return reply.badRequest(zodMessage(body.error));
    if (!(await db.film.findUnique({ where: { id: own } }))) return reply.notFound("That film was removed.");
    const wrong = await problem(body.data, own);
    return wrong ? reply.badRequest(wrong) : db.film.update({ where: { id: own }, data: body.data });
  });
  app.delete("/api/admin/films/:id", edit, async (req, reply) => {
    const own = (req.params as { id: string }).id;
    if (await db.filmRental.count({ where: { filmId: own, stayId: { not: null }, endsAt: { gt: now() } } })) return reply.conflict("A guest has rented this film. Hide it now, and remove it when the rental ends.");
    await db.film.deleteMany({ where: { id: own } });
    return reply.code(204).send();
  });

  // ---- Room TV ----
  const tvRoom = async (req: FastifyRequest) => (fromGuestWifi(req.ip) ? null : roomTvFor(db, req));
  const offered = (f: Film) => ({ id: f.id, title: f.title, description: f.description, genre: f.genre, year: f.year, minutes: f.minutes, rating: f.rating, language: f.language, priceCents: f.priceCents, hours: f.hours, locked: f.locked,
    posterUrl: f.posterId ? "/media/files/" + f.posterId : null });

  app.get("/api/tv/films", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const found = await tvRoom(req);
    if (!found) return reply.unauthorized("Set up this TV.");
    const { room } = found;
    if (!occupied(room)) return { stay: null, currency: null, films: [] };
    const [rentals, { currency }] = await Promise.all([db.filmRental.findMany({ where: { roomId: room.id, stayId: room.stayId, endsAt: { gt: now() } } }), opts.money()]);
    // A film staff hide stays with the guest who has already paid for it.
    const films = await db.film.findMany({ where: { OR: [{ isActive: true }, { id: { in: rentals.map((r) => r.filmId) } }] }, orderBy: [{ genre: "asc" }, { title: "asc" }] });
    return { stay: room.stayId, currency, films: films.map((f) => { const r = rentals.find((v) => v.filmId === f.id); return { ...offered(f), rented: r ? { until: r.endsAt, position: r.position } : null }; }) };
  });

  app.post("/api/tv/films/:id/watch", { bodyLimit: 512 }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const body = watchBody.safeParse(req.body), filmId = (req.params as { id: string }).id;
    if (!body.success) return reply.badRequest("Choose a film.");
    const found = await tvRoom(req);
    if (!found) return reply.unauthorized("Set up this TV.");
    if (presses.blocked(found.tv.id)) return reply.tooManyRequests("Please wait before trying again.");
    presses.fail(found.tv.id);
    const film = await db.film.findUnique({ where: { id: filmId } });
    if (!film) return reply.notFound("This film is no longer available.");
    if (film.locked) {
      const answer = body.data.pin ? await opts.pin.check(req.ip, body.data.pin) : { status: 403, message: "Enter the PIN." };
      if (answer) return reply.code(answer.status).send({ message: answer.message });
    }
    const { currency, posts } = await opts.money(), at = now(), { stay, priceCents } = body.data;
    // The rental and its charge are saved together, and the room is locked, so pressing twice never bills twice.
    const result = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Room" WHERE id = ${found.room.id} FOR UPDATE`;
      const room = await tx.room.findUniqueOrThrow({ where: { id: found.room.id } });
      if (room.stayId !== stay || !occupied(room)) return "This stay has ended.";
      const held = await tx.filmRental.findFirst({ where: { roomId: room.id, stayId: stay, filmId, endsAt: { gt: at } } });
      if (held) return held;
      const fresh = await tx.film.findUnique({ where: { id: filmId } });
      if (!fresh?.isActive) return "This film is no longer available.";
      if (priceCents === undefined) return "Your rental has ended. Choose the film again to rent it.";
      if (fresh.priceCents !== priceCents) return "The price has changed. Please check it and try again.";
      const rental = await tx.filmRental.create({ data: { filmId, roomId: room.id, stayId: stay, priceCents, currency, endsAt: new Date(+at + fresh.hours * HOUR) } });
      if (priceCents) await tx.wifiCharge.create({ data: { kind: "FILM", codeId: "film:" + rental.id, planId: "", planName: "In-room film", areaName: "Films", roomNumber: room.roomNumber, reservationId: room.reservationId,
        amountCents: priceCents, currency, state: posts ? "WAITING" : "MANUAL" } });
      return rental;
    });
    if (typeof result === "string") return reply.conflict(result);
    for (const [k, t] of tickets) if (t.until <= +at || t.tv === found.tv.id) tickets.delete(k);
    const ticket = randomBytes(24).toString("base64url");
    tickets.set(ticket, { rental: result.id, tv: found.tv.id, ip: req.ip, until: +at + TICKET_MS });
    return { url: "/api/tv/films/stream/" + ticket, position: result.position, until: result.endsAt };
  });

  app.put("/api/tv/films/:id/position", { bodyLimit: 256 }, async (req, reply) => {
    const body = placeBody.safeParse(req.body);
    if (!body.success) return reply.badRequest("Send the place in seconds.");
    const found = await tvRoom(req);
    if (!found) return reply.unauthorized("Set up this TV.");
    await db.filmRental.updateMany({ where: { filmId: (req.params as { id: string }).id, roomId: found.room.id, stayId: body.data.stay }, data: { position: body.data.seconds } });
    return reply.code(204).send();
  });

  // A video element can't send the TV's token, so the address carries a ticket that only works from that TV.
  app.get("/api/tv/films/stream/:ticket", async (req, reply) => {
    const t = tickets.get((req.params as { ticket: string }).ticket);
    if (!t || t.ip !== req.ip || t.until <= +now()) return reply.notFound();
    const rental = await db.filmRental.findUnique({ where: { id: t.rental }, include: { room: true, film: true } });
    if (!rental?.room || rental.room.stayId !== rental.stayId || !occupied(rental.room)) return reply.notFound();
    const item = await app.media.item(rental.film.mediaId);
    if (!item?.mime) return reply.notFound();
    return sendFile(req, reply, opts.dir, { id: item.id, mime: item.mime }, "private, no-store");
  });

  /** Once a guest has left, a rental keeps only the film, the day and the price. */
  const forget = () => db.$executeRaw`UPDATE "FilmRental" f SET "roomId" = NULL, "stayId" = NULL WHERE f."stayId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Room" r WHERE r.id = f."roomId" AND r."stayId" = f."stayId")`;
  let timer: NodeJS.Timeout | undefined;
  app.addHook("onClose", async () => clearInterval(timer));
  return { forget, start() {
    const run = () => void forget().catch(() => app.log.warn("Film rentals of guests who left could not be tidied"));
    timer = setInterval(run, HOUR); timer.unref(); run();
  } };
}
