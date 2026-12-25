import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AttemptLimiter } from "./attempt-limiter.js";
import { requireAnyPermission, requirePermission } from "./auth.js";
import { fromGuestWifi } from "./guest-network.js";
import { hashToken, roomTvFor } from "./guest-services/token.js";
import { zodMessage } from "./zod-message.js";

const ID = "emergency", CLEAR_MS = 5 * 60_000, DRILL_MS = 30 * 60_000, NOW_MS = 30_000;
const words = (max: number, name: string) => z.string().trim().min(1, `Enter ${name}`).max(max);
const text = z.object({ language: words(40, "the language"), title: words(60, "a heading"), body: words(300, "what guests should do") }).strict();
const texts = z.array(text).min(1, "Write the message").max(6, "Use up to six languages");
const start = z.object({ kind: z.enum(["emergency", "drill"]), texts, rooms: z.array(z.string().min(1).max(40)).min(1, "Choose at least one room").max(5000).nullable() }).strict();
const saved = z.object({ id: z.string().regex(/^[\w-]{1,40}$/), name: words(60, "a name"), texts }).strict();
const messages = z.object({ messages: z.array(saved).max(20, "Save up to 20 messages") }).strict()
  .refine((v) => new Set(v.messages.map((m) => m.id)).size === v.messages.length, "Each message needs its own ID");

type Text = z.infer<typeof text>;
type Active = { id: string; kind: "emergency" | "drill"; texts: Text[]; rooms: string[] | null; startedAt: string; startedBy: string };
type State = { active: Active | null; clear: { id: string; rooms: string[] | null; until: string } | null; messages: z.infer<typeof saved>[]; panel: { hash: string; messageId: string } | null };
type Seen = { room: string | null; at: number; read: boolean };

const STARTERS: State["messages"] = [
  { id: "leave", name: "Leave the building", texts: [{ language: "English", title: "Leave the building now", body: "Use the nearest stairs. Do not use the lifts. Leave your belongings and go to the assembly point." }] },
  { id: "stay", name: "Stay in your room", texts: [{ language: "English", title: "Stay in your room", body: "Close your door and windows. Stay inside until staff tell you it is safe." }] },
  { id: "weather", name: "Severe weather", texts: [{ language: "English", title: "Severe weather", body: "Stay indoors and away from windows. Watch this screen for updates." }] },
];
const digest = (v: string) => createHash("sha256").update(v).digest();

/** One message that takes over every hotel screen until staff end it. */
export function registerEmergency(app: FastifyInstance, db: PrismaClient, now: () => number = Date.now) {
  const manage = { preHandler: requirePermission("guests.manage") }, setup = { preHandler: requirePermission("config.manage") };
  const failures = new AttemptLimiter(10, 15 * 60_000);
  // shortcut: in memory, for one API process. Screens report again within seconds of a restart.
  const seen = new Map<string, Seen>();
  let cache: State | null = null, turn: Promise<unknown> = Promise.resolve();

  const read = async (): Promise<State> => {
    if (!cache) {
      const p = ((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload ?? {}) as Partial<State>;
      cache ??= { active: p.active ?? null, clear: p.clear ?? null, messages: p.messages ?? STARTERS, panel: p.panel ?? null };
    }
    // A forgotten drill must not hold the TVs all night. A real emergency only ends when a person or the panel says so.
    if (cache.active?.kind === "drill" && now() - Date.parse(cache.active.startedAt) > DRILL_MS) return { ...cache, active: null };
    return cache;
  };
  /** One change at a time. `urgent` shows on screens even when it can't be saved; everything else must be saved first. */
  const change = (f: (s: State) => State, urgent = false) => {
    const run = turn.then(async () => {
      const next = f(await read()), payload = next as unknown as Prisma.InputJsonValue;
      if (urgent) cache = next;
      try { await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } }); } catch (error) {
        if (!urgent) throw error;
        app.log.error({ error }, "The emergency message is on screens but could not be saved, so a restart would lose it");
      }
      return (cache = next);
    });
    turn = run.catch(() => {});
    return run;
  };
  const begin = (kind: Active["kind"], list: Text[], rooms: string[] | null, by: string) => {
    seen.clear();
    return change((s) => ({ ...s, clear: null, active: { id: randomUUID(), kind, texts: list, rooms, startedAt: new Date(now()).toISOString(), startedBy: by } }), true);
  };
  const end = (allClear: boolean) => change((s) => ({ ...s, active: null, clear: allClear && s.active ? { id: randomUUID(), rooms: s.active.rooms, until: new Date(now() + CLEAR_MS).toISOString() } : null }), true);

  /** The room behind a paired TV or iPad. Only these count as reached: a room number in a web address proves nothing. */
  const screenOf = async (req: FastifyRequest): Promise<{ key: string; room: string | null }> => {
    const tv = await roomTvFor(db, req);
    if (tv) return { key: "tv:" + tv.tv.id, room: tv.room.roomNumber };
    const tablet = req.headers.cookie?.match(/(?:^|; *)hotelTablet=([a-f0-9]{64})(?:;|$)/)?.[1];
    const found = tablet && await db.roomTablet.findUnique({ where: { tokenHash: hashToken(tablet) }, select: { room: { select: { roomNumber: true } } } });
    return found ? { key: "tablet:" + found.room.roomNumber, room: found.room.roomNumber } : { key: "ip:" + req.ip, room: null };
  };

  app.get("/api/emergency", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const s = await read(), live = s.active ?? (s.clear && Date.parse(s.clear.until) > now() ? s.clear : null);
    if (!live) return { active: null };
    const q = req.query as { room?: unknown; shown?: unknown; read?: unknown };
    const guest = fromGuestWifi(req.ip), screen = guest ? null : await screenOf(req).catch(() => ({ key: "ip:" + req.ip, room: null }));
    // A screen that can't prove its room still shows a message meant for the room it says it is in.
    const room = screen?.room ?? (typeof q.room === "string" ? q.room : null);
    if (live.rooms && !(room && live.rooms.includes(room))) return { active: null };
    if (screen && s.active && q.shown === s.active.id && (seen.has(screen.key) || seen.size < 20_000)) {
      seen.set(screen.key, { room: screen.room, at: now(), read: q.read === "1" || !!seen.get(screen.key)?.read });
    }
    return { active: s.active ? { id: s.active.id, kind: s.active.kind, texts: s.active.texts } : { id: live.id, kind: "clear", texts: [{ language: "English", title: "All clear", body: "It is safe. Thank you for your help." }] } };
  });

  app.get("/api/ops/emergency", { preHandler: requireAnyPermission("guests.manage", "config.manage", "system.view") }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const s = await read(), base = { active: s.active, messages: s.messages, panel: s.panel && { messageId: s.panel.messageId } };
    if ((req.query as { brief?: string }).brief) return { active: s.active };
    const rows = await db.room.findMany({ where: { isActive: true }, orderBy: { roomNumber: "asc" }, select: { roomNumber: true, tablet: { select: { tokenHash: true } }, tvs: { select: { tokenHash: true } } } });
    const all = rows.map((r) => ({ room: r.roomNumber, screens: r.tvs.filter((t) => t.tokenHash).length + (r.tablet?.tokenHash ? 1 : 0) }));
    if (!s.active) return { ...base, rooms: all, others: 0 };
    const { rooms } = s.active, list = [...seen.values()];
    return { ...base, others: list.filter((v) => !v.room).length, rooms: all.filter((r) => !rooms || rooms.includes(r.room)).map((r) => {
      const mine = list.filter((v) => v.room === r.room);
      return { ...r, state: mine.some((v) => v.read) ? "read" : mine.some((v) => now() - v.at < NOW_MS) ? "showing" : mine.length ? "lost" : r.screens ? "waiting" : "none" };
    }) };
  });
  app.post("/api/ops/emergency", manage, async (req, reply) => {
    const b = start.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (b.data.rooms) {
      const known = await db.room.count({ where: { roomNumber: { in: b.data.rooms }, isActive: true } });
      if (known !== new Set(b.data.rooms).size) return reply.badRequest("One of these rooms doesn’t exist. Reload the page.");
    }
    return reply.code(201).send({ id: (await begin(b.data.kind, b.data.texts, b.data.rooms, req.account!.username)).active!.id });
  });
  app.post("/api/ops/emergency/end", manage, async (req, reply) => {
    const b = z.object({ allClear: z.boolean() }).strict().safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    await end(b.data.allClear);
    return reply.code(204).send();
  });
  app.put("/api/ops/emergency/messages", manage, async (req, reply) => {
    const b = messages.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    const { panel } = await read();
    if (panel && !b.data.messages.some((m) => m.id === panel.messageId)) return reply.conflict("The fire panel uses this message. Choose another one for it first.");
    await change((s) => ({ ...s, messages: b.data.messages }));
    return b.data;
  });

  // The building's own alarm panel, through a relay that can send a web request.
  app.post("/api/ops/emergency/panel", setup, async (req, reply) => {
    const b = z.object({ messageId: z.string().max(40) }).strict().safeParse(req.body);
    if (!b.success || !(await read()).messages.some((m) => m.id === b.data.messageId)) return reply.badRequest("Choose a saved message.");
    const key = randomBytes(32).toString("base64url");
    await change((s) => ({ ...s, panel: { hash: digest(key).toString("hex"), messageId: b.data.messageId } }));
    reply.header("Cache-Control", "no-store");
    return { key };
  });
  app.delete("/api/ops/emergency/panel", setup, async (_req, reply) => { await change((s) => ({ ...s, panel: null })); return reply.code(204).send(); });
  app.post("/api/emergency/panel", { bodyLimit: 1024 }, async (req, reply) => {
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel’s own network.");
    if (failures.blocked(req.ip)) return reply.tooManyRequests("Too many failed attempts. Try again later.");
    const s = await read(), given = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? "")?.[1];
    if (!s.panel || !given || !timingSafeEqual(digest(given), Buffer.from(s.panel.hash, "hex"))) { failures.fail(req.ip); return reply.unauthorized("Invalid or missing key"); }
    const b = z.object({ state: z.enum(["alarm", "normal"]) }).strict().safeParse(req.body);
    if (!b.success) return reply.badRequest("Send a state of alarm or normal.");
    const list = s.messages.find((m) => m.id === s.panel!.messageId)!.texts;
    // Panels repeat themselves. A repeat changes nothing, and the panel never ends or replaces what staff started.
    if (b.data.state === "alarm" && s.active?.kind !== "emergency") { await begin("emergency", list, null, "Alarm panel"); app.log.warn("The alarm panel started an emergency message"); }
    if (b.data.state === "normal" && s.active?.startedBy === "Alarm panel") await end(true);
    return reply.code(204).send();
  });
}
