import { randomBytes, randomInt } from "node:crypto";
import type { LobbyScreen, PrismaClient, ScreenShow } from "@prisma/client";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { AttemptLimiter } from "./attempt-limiter.js";
import { requirePermission } from "./auth.js";
import { fromGuestWifi } from "./guest-network.js";
import { eventsToday } from "./meetings.js";
import { hashToken } from "./guest-services/token.js";
import { zodMessage } from "./zod-message.js";

const id = z.string().min(1).max(80), minute = z.number().int().min(0).max(1439);
const name = z.string().trim().min(1, "Enter a name").max(60);
const show = z.object({
  name, ticker: z.string().trim().max(300).nullable(), clock: z.boolean(), events: z.boolean().default(false),
  items: z.array(z.object({ mediaId: id, seconds: z.number().int().min(3).max(600) }).strict()).max(100),
}).strict();
const slot = z.object({ days: z.array(z.number().int().min(0).max(6)).min(1, "Choose at least one day").max(7), from: minute, to: minute, showId: id }).strict();
const screen = z.object({ name, showId: id.nullable(), schedule: z.array(slot).max(20) }).strict();
const alert = z.object({ text: z.string().trim().min(1, "Enter a message").max(300), until: z.iso.datetime({ offset: true }) }).strict();
const ALERT = "screen-alert";
export type Slot = z.infer<typeof slot>;
type Item = z.infer<typeof show>["items"][number];

/** The first slot that covers this moment wins. One that ends before it starts runs past midnight and belongs to the day it began. */
export function showAt(s: { showId: string | null; schedule: Slot[] }, now: Date): string | null {
  const m = now.getHours() * 60 + now.getMinutes(), today = now.getDay(), yesterday = (today + 6) % 7;
  return s.schedule.find(({ days, from, to }) => from < to ? days.includes(today) && m >= from && m < to
    : (days.includes(today) && m >= from) || (days.includes(yesterday) && m < to))?.showId ?? s.showId;
}

/** Pictures and videos a show still uses, so nobody deletes one that is on a screen. */
export const showMedia = async (db: PrismaClient) => (await db.screenShow.findMany()).map((s) => ({ name: s.name, ids: (s.items as Item[]).map((i) => i.mediaId) }));

export function registerScreens(app: FastifyInstance, db: PrismaClient) {
  const edit = { preHandler: requirePermission("content.manage") };
  const attempts = new AttemptLimiter(12, 60_000), everyone = new AttemptLimiter(30, 60_000);
  const key = (req: { params: unknown }) => (req.params as { id: string }).id;
  const code = (e: unknown) => (e as { code?: string }).code;
  const saving = async <T,>(reply: FastifyReply, run: () => Promise<T>) => {
    try { return await run(); } catch (e) {
      if (code(e) === "P2002") return reply.conflict("That name is already used.");
      if (code(e) === "P2003") return reply.badRequest("That show no longer exists.");
      if (code(e) === "P2025") return reply.notFound("It was removed. Reload the page.");
      throw e;
    }
  };
  const view = ({ codeHash, tokenHash, ...s }: LobbyScreen) => ({ ...s, paired: !!tokenHash });
  const readAlert = async (now: Date) => {
    const a = alert.safeParse((await db.siteConfig.findUnique({ where: { id: ALERT } }))?.payload);
    return a.success && new Date(a.data.until) > now ? a.data : null;
  };
  const playable = async (items: Item[]) => {
    const media = new Map((await app.media.items()).map((m) => [m.id, m]));
    return items.flatMap((i) => {
      const m = media.get(i.mediaId);
      return m?.isActive && m.uploaded && (m.type === "IMAGE" || m.type === "VIDEO") ? [{ id: m.id, url: "/media/files/" + m.id, type: m.type, seconds: i.seconds }] : [];
    });
  };
  const badItems = async (items: Item[]) => (await playable(items)).length !== items.length;
  const missingShow = async (b: z.infer<typeof screen>) => {
    const used = [...new Set([b.showId, ...b.schedule.map((s) => s.showId)].filter((v): v is string => !!v))];
    return (await db.screenShow.count({ where: { id: { in: used } } })) !== used.length;
  };

  app.get("/api/screens", edit, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const now = new Date(), [screens, shows, urgent] = await Promise.all([db.lobbyScreen.findMany({ orderBy: { name: "asc" } }), db.screenShow.findMany({ orderBy: { name: "asc" } }), readAlert(now)]);
    return { screens: screens.map((s) => ({ ...view(s), playing: showAt({ showId: s.showId, schedule: s.schedule as Slot[] }, now) })), shows, alert: urgent };
  });
  app.post("/api/screens", edit, async (req, reply) => {
    const b = screen.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (await missingShow(b.data)) return reply.badRequest("That show no longer exists.");
    return saving(reply, async () => reply.code(201).send(view(await db.lobbyScreen.create({ data: b.data }))));
  });
  app.put("/api/screens/:id", edit, async (req, reply) => {
    const b = screen.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (await missingShow(b.data)) return reply.badRequest("That show no longer exists.");
    return saving(reply, async () => view(await db.lobbyScreen.update({ where: { id: key(req) }, data: b.data })));
  });
  app.delete("/api/screens/:id", edit, async (req, reply) => {
    await db.lobbyScreen.deleteMany({ where: { id: key(req) } });
    return reply.code(204).send();
  });
  // A screen that is already connected keeps playing until the new one types the code.
  app.post("/api/screens/:id/code", edit, async (req, reply) => {
    const codeUntil = new Date(Date.now() + 600_000);
    for (let attempt = 0; ; attempt++) {
      const digits = String(randomInt(0, 1_000_000)).padStart(6, "0");
      try {
        const { count } = await db.lobbyScreen.updateMany({ where: { id: key(req) }, data: { codeHash: hashToken(digits), codeUntil } });
        if (!count) return reply.notFound("Screen not found.");
        reply.header("Cache-Control", "no-store");
        return { code: digits, codeUntil };
      } catch (e) { if (code(e) !== "P2002" || attempt >= 2) throw e; }
    }
  });

  app.post("/api/screen-shows", edit, async (req, reply) => {
    const b = show.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (await badItems(b.data.items)) return reply.badRequest("Only uploaded pictures and videos can go on a screen.");
    return saving(reply, async () => reply.code(201).send(await db.screenShow.create({ data: b.data })));
  });
  app.put("/api/screen-shows/:id", edit, async (req, reply) => {
    const b = show.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (await badItems(b.data.items)) return reply.badRequest("Only uploaded pictures and videos can go on a screen.");
    return saving(reply, () => db.screenShow.update({ where: { id: key(req) }, data: b.data }));
  });
  app.delete("/api/screen-shows/:id", edit, async (req, reply) => {
    const uses = (await db.lobbyScreen.findMany()).filter((s) => s.showId === key(req) || (s.schedule as Slot[]).some((t) => t.showId === key(req)));
    if (uses.length) return reply.conflict("Still on: " + uses.map((s) => s.name).join(", ") + ". Choose another show there first.");
    await db.screenShow.deleteMany({ where: { id: key(req) } });
    return reply.code(204).send();
  });
  app.put("/api/screen-alert", edit, async (req, reply) => {
    const b = alert.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    await db.siteConfig.upsert({ where: { id: ALERT }, create: { id: ALERT, payload: b.data }, update: { payload: b.data } });
    return b.data;
  });
  app.delete("/api/screen-alert", edit, async (_req, reply) => {
    await db.siteConfig.deleteMany({ where: { id: ALERT } });
    return reply.code(204).send();
  });

  // The screen itself
  app.post("/api/screen/pair", { bodyLimit: 1024 }, async (req, reply) => {
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    if (attempts.blocked(req.ip) || everyone.blocked("all")) return reply.tooManyRequests("Try again in a minute.");
    const b = z.object({ code: z.string().regex(/^\d{6}$/) }).strict().safeParse(req.body), token = randomBytes(32).toString("hex"), now = new Date();
    const done = b.success && await db.lobbyScreen.updateMany({ where: { codeHash: hashToken(b.data.code), codeUntil: { gt: now } }, data: { codeHash: null, codeUntil: null, tokenHash: hashToken(token), lastSeen: now } });
    if (!done || !done.count) {
      attempts.fail(req.ip); everyone.fail("all");
      return reply.badRequest("The setup code is wrong, used or expired.");
    }
    reply.header("Cache-Control", "no-store");
    return { token };
  });
  app.get("/api/screen", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    const token = req.headers["x-screen"], now = new Date();
    const s = typeof token === "string" && /^[0-9a-f]{64}$/.test(token) ? await db.lobbyScreen.findUnique({ where: { tokenHash: hashToken(token) } }) : null;
    if (!s) return reply.unauthorized("Set up this screen.");
    if (!s.lastSeen || now.getTime() - s.lastSeen.getTime() > 60_000) await db.lobbyScreen.updateMany({ where: { id: s.id }, data: { lastSeen: now } });
    const showId = showAt({ showId: s.showId, schedule: s.schedule as Slot[] }, now);
    const [playing, urgent] = await Promise.all([showId ? db.screenShow.findUnique({ where: { id: showId } }) : null as ScreenShow | null, readAlert(now)]);
    return { name: s.name, now, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, alert: urgent?.text ?? null, ticker: playing?.ticker ?? null, clock: playing?.clock ?? true, ...(playing?.events && { events: await eventsToday(db, now) }), items: playing ? await playable(playing.items as Item[]) : [] };
  });
}
