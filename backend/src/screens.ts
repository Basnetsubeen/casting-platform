import { configRevision, staleConfig, conflictMessage } from "./config-revision.js";
import { randomBytes, randomInt } from "node:crypto";
import type { LobbyScreen, Prisma, PrismaClient, ScreenShow } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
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
      if (code(e) === "P2002") { reply.conflict("That name is already used."); return; }
      if (code(e) === "P2003") { reply.badRequest("That show no longer exists."); return; }
      if (code(e) === "P2025") { reply.notFound("It was removed. Reload the page."); return; }
      throw e;
    }
  };
  const screenRevision = (s: LobbyScreen) => configRevision(s.id, s.name, s.showId, s.schedule);
  const showRevision = (s: ScreenShow) => configRevision(s.id, s.name, s.ticker, s.clock, s.events, s.items);
  const showView = (s: ScreenShow) => ({ ...s, revision: showRevision(s) });
  const view = (row: LobbyScreen) => {
    const { codeHash, tokenHash, ...s } = row;
    return { ...s, paired: !!tokenHash, revision: screenRevision(row) };
  };

  // Schedule slots are JSON references. Keep reference checks and changes
  // in one transaction so a show cannot disappear while it is assigned.
  const change = <T,>(reply: FastifyReply, write: (tx: Prisma.TransactionClient) => Promise<T>) =>
    saving(reply, () => db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(813382572)`;
      return write(tx);
    }));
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
  const missingShow = async (tx: Prisma.TransactionClient, b: z.infer<typeof screen>) => {
    const used = [...new Set([b.showId, ...b.schedule.map((s) => s.showId)].filter((v): v is string => !!v))];
    return (await tx.screenShow.count({ where: { id: { in: used } } })) !== used.length;
  };

  app.get("/api/screens", edit, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const now = new Date(), [screens, shows, urgent] = await Promise.all([db.lobbyScreen.findMany({ orderBy: { name: "asc" } }), db.screenShow.findMany({ orderBy: { name: "asc" } }), readAlert(now)]);
    return { screens: screens.map((s) => ({ ...view(s), playing: showAt({ showId: s.showId, schedule: s.schedule as Slot[] }, now) })), shows: shows.map(showView), alert: urgent };
  });
  const saveScreen = async (req: FastifyRequest, reply: FastifyReply, id?: string) => {
    const b = screen.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    const result = await change(reply, async tx => {
      if (await missingShow(tx, b.data)) return { error: "missing" } as const;
      if (!id) return view(await tx.lobbyScreen.create({ data: b.data }));
      const old = await tx.lobbyScreen.findUnique({ where: { id } });
      if (!old) return { error: "gone" } as const;
      if (staleConfig(req, screenRevision(old))) return { error: "stale" } as const;
      return view(await tx.lobbyScreen.update({ where: { id }, data: b.data }));
    });
    if (!result) return reply;
    if ("error" in result) {
      if (result.error === "gone") return reply.notFound("It was removed. Reload the page.");
      if (result.error === "missing") return reply.badRequest("That show no longer exists.");
      return reply.conflict(conflictMessage);
    }
    return reply.code(id ? 200 : 201).send(result);
  };
  app.post("/api/screens", edit, (req, reply) => saveScreen(req, reply));
  app.put("/api/screens/:id", edit, (req, reply) => saveScreen(req, reply, key(req)));
  app.delete("/api/screens/:id", edit, async (req, reply) => {
    const id = key(req);
    const reason = await change(reply, async tx => {
      const old = await tx.lobbyScreen.findUnique({ where: { id } });
      if (!old) return null;
      if (staleConfig(req, screenRevision(old))) return conflictMessage;
      await tx.lobbyScreen.delete({ where: { id } });
      return null;
    });
    if (reason === undefined) return reply;
    return reason ? reply.conflict(reason) : reply.code(204).send();
  });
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

  const saveShow = async (req: FastifyRequest, reply: FastifyReply, id?: string) => {
    const b = show.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (await badItems(b.data.items)) return reply.badRequest("Only uploaded pictures and videos can go on a screen.");
    const result = await change(reply, async tx => {
      if (!id) return showView(await tx.screenShow.create({ data: b.data }));
      const old = await tx.screenShow.findUnique({ where: { id } });
      if (!old) return { error: "gone" } as const;
      if (staleConfig(req, showRevision(old))) return { error: "stale" } as const;
      return showView(await tx.screenShow.update({ where: { id }, data: b.data }));
    });
    if (!result) return reply;
    if ("error" in result) {
      if (result.error === "gone") return reply.notFound("It was removed. Reload the page.");
      return reply.conflict(conflictMessage);
    }
    return reply.code(id ? 200 : 201).send(result);
  };
  app.post("/api/screen-shows", edit, (req, reply) => saveShow(req, reply));
  app.put("/api/screen-shows/:id", edit, (req, reply) => saveShow(req, reply, key(req)));
  app.delete("/api/screen-shows/:id", edit, async (req, reply) => {
    const id = key(req);
    const reason = await change(reply, async tx => {
      const old = await tx.screenShow.findUnique({ where: { id } });
      if (!old) return null;
      if (staleConfig(req, showRevision(old))) return conflictMessage;
      const uses = (await tx.lobbyScreen.findMany({ select: { name: true, showId: true, schedule: true } }))
        .filter(s => s.showId === id || (s.schedule as Slot[]).some(t => t.showId === id));
      if (uses.length) return "Still on: " + uses.map(s => s.name).join(", ") + ". Choose another show there first.";
      await tx.screenShow.delete({ where: { id } });
      return null;
    });
    if (reason === undefined) return reply;
    return reason ? reply.conflict(reason) : reply.code(204).send();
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
