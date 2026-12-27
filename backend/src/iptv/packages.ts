import { roomTvFor } from "../guest-services/token.js";
import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AttemptLimiter } from "../attempt-limiter.js";
import { requirePermission } from "../auth.js";
import { fromGuestWifi } from "../guest-network.js";
import { hashPassword, verifyPassword } from "../passwords.js";
import { zodMessage } from "../zod-message.js";

/** Channel groups each TV class does not get, and the groups that ask for a PIN. "" is a channel without a group. */
type Packages = { hidden: Record<string, string[]>; locked: string[]; pinHash: string | null };
type Asked = { room?: string | null; tv?: string | null; phone?: boolean; unlock?: unknown; scope?: string };
type Grouped = { category?: string | null };
export type ChannelRules = { offers(c: Grouped): boolean; locked(c: Grouped): boolean };

const ID = "iptv-packages", UNLOCK_MS = 4 * 60 * 60_000;
const key = (group: string | null | undefined) => (group ?? "").trim().toLowerCase();
const group = z.string().max(40).transform(key);
const stored = z.object({ hidden: z.record(z.string(), z.array(z.string())).catch({}), locked: z.array(z.string()).catch([]), pinHash: z.string().nullable().catch(null) });
const body = z.strictObject({
  hidden: z.record(z.string().max(64), z.array(group).max(200)),
  locked: z.array(group).max(200),
  pin: z.string().regex(/^\d{4,6}$/, "Use a PIN of 4 to 6 digits").optional(),
});
const ask = z.strictObject({ channelId: z.string().regex(/^[\w-]{1,64}$/), pin: z.string().regex(/^\d{4,6}$/) });

const read = async (db: PrismaClient): Promise<Packages> => stored.parse((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload ?? {});

// Kept in memory: a restart only means typing the PIN again.
type Enrollment = Awaited<ReturnType<typeof roomTvFor>>;
const scopeOf = (req: FastifyRequest, tv: Enrollment) => tv
  ? JSON.stringify([tv.tv.id, tv.room.stayId]) : req.ip;
const unlocked = new Map<string, { until: number; scope: string }>();
function open(token: unknown, scope?: string) {
  const grant = typeof token === "string" && unlocked.get(token);
  return !!grant && grant.scope === scope && grant.until > Date.now();
}

/** What one TV or phone may see. A TV names its own room, so this decides what is offered. Only the PIN is a lock. */
export async function channelRules(db: PrismaClient, asked: Asked): Promise<ChannelRules> {
  const p = await read(db), locked = new Set(p.locked);
  let hidden = new Set<string>();
  if (Object.values(p.hidden).some((v) => v.length)) {
    const [room, tv] = await Promise.all([
      asked.room ? db.room.findUnique({ where: { roomNumber: asked.room }, select: { tvClassId: true } }) : null,
      asked.tv ? db.tvOverride.findUnique({ where: { deviceId: asked.tv }, select: { tvClassId: true } }) : null,
    ]);
    const own = [tv?.tvClassId, room?.tvClassId].filter((v) => !!v) as string[];
    const live = await db.tvClass.findMany({ where: { OR: [{ id: { in: own } }, { isDefault: true }], published: { not: Prisma.AnyNull } }, select: { id: true, isDefault: true } });
    const cls = own.find((id) => live.some((c) => c.id === id)) ?? live.find((c) => c.isDefault)?.id;
    hidden = new Set(cls ? p.hidden[cls] ?? [] : []);
  }
  const through = !asked.phone && open(asked.unlock, asked.scope);
  return {
    // A phone has no PIN screen, so locked groups stay on the TV.
    offers: (c) => !hidden.has(key(c.category)) && !(asked.phone && locked.has(key(c.category))),
    locked: (c) => !through && locked.has(key(c.category)),
  };
}

const text = (v: unknown) => (typeof v === "string" && v && v.length <= 128 ? v : null);
/** The rules for a request from a TV, from what it says about itself. */
export const tvRules = async (db: PrismaClient, req: FastifyRequest, enrollment?: Enrollment) => {
  const tv = enrollment === undefined ? await roomTvFor(db, req) : enrollment;
  const q = (req.query ?? {}) as { room?: unknown; tv?: unknown };
  return channelRules(db, { room: tv?.room.roomNumber ?? text(q.room), tv: text(q.tv), scope: scopeOf(req, tv), unlock: req.headers["x-live-unlock"] });
};

/** The hotel's one TV PIN, for channels and films. `check` answers null when it is right. */
export type PinCheck = { isSet(): Promise<boolean>; check(ip: string, pin: string): Promise<{ status: number; message: string } | null> };

export function registerChannelPackages(app: FastifyInstance, db: PrismaClient): PinCheck {
  const can = { onRequest: requirePermission("content.manage"), preHandler: requirePermission("content.manage") };
  const view = async () => {
    const [p, classes, rows] = await Promise.all([read(db), db.tvClass.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, isDefault: true } }), db.iptvChannel.findMany({ select: { category: true } })]);
    const groups = new Map<string, { id: string; name: string; channels: number }>();
    for (const { category } of rows) {
      const id = key(category), g = groups.get(id) ?? { id, name: category?.trim() || "No group", channels: 0 };
      g.channels++; groups.set(id, g);
    }
    return { classes, groups: [...groups.values()].sort((a, b) => a.name.localeCompare(b.name)), hidden: p.hidden, locked: p.locked, pinSet: !!p.pinHash };
  };
  app.get("/api/admin/iptv/packages", can, async (_req, reply) => { reply.header("Cache-Control", "no-store"); return view(); });
  app.put("/api/admin/iptv/packages", can, async (req, reply) => {
    const parsed = body.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const { hidden, locked, pin } = parsed.data, before = await read(db), known = new Set((await db.tvClass.findMany({ select: { id: true } })).map((c) => c.id));
    if (locked.length && !pin && !before.pinHash) return reply.badRequest("Set a PIN before you lock a group.");
    const payload: Packages = { hidden: Object.fromEntries(Object.entries(hidden).filter(([id, v]) => known.has(id) && v.length)), locked, pinHash: pin ? await hashPassword(pin) : before.pinHash };
    await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } });
    if (pin) unlocked.clear();
    return view();
  });

  const tries = new AttemptLimiter(5, 15 * 60_000), checking = new Set<string>();
  const pin: PinCheck = {
    isSet: async () => !!(await read(db)).pinHash,
    async check(ip, value) {
      // One check at a time for each TV, so tries sent together can't slip past the limit.
      if (tries.blocked(ip) || checking.has(ip)) return { status: 429, message: "Too many tries. Wait 15 minutes, or call reception." };
      checking.add(ip);
      try {
        const { pinHash } = await read(db);
        if (pinHash && (await verifyPassword(value, pinHash))) return null;
        tries.fail(ip);
        return { status: 403, message: "That PIN isn’t right. Reception can help." };
      } finally { checking.delete(ip); }
    },
  };
  app.post("/api/iptv/unlock", { bodyLimit: 256 }, async (req, reply) => {
    if (fromGuestWifi(req.ip)) return reply.code(403).send({ message: "Live TV isn't available on guest Wi-Fi." });
    reply.header("Cache-Control", "no-store");
    const parsed = ask.safeParse(req.body);
    if (!parsed.success) return tries.blocked(req.ip) ? reply.code(429).send({ message: "Too many tries. Wait 15 minutes, or call reception." }) : reply.badRequest("Enter the PIN.");
    const tv = await roomTvFor(db, req);
    if (req.headers["x-room-tv"] !== undefined && (!tv?.room.isActive || tv.tv.resetId || (req.headers["x-room-stay"] && req.headers["x-room-stay"] !== tv.room.stayId)))
      return reply.forbidden("Check the TV assignment.");
    const wrong = await pin.check(req.ip, parsed.data.pin);
    if (wrong) return reply.code(wrong.status).send({ message: wrong.message });
    const row = await db.iptvChannel.findUnique({ where: { id: parsed.data.channelId }, select: { isActive: true, source: true, backupSource: true } });
    if (!row?.isActive) return reply.notFound();
    const now = Date.now(), token = randomUUID();
    for (const [t, { until }] of unlocked) if (until <= now) unlocked.delete(t);
    if (unlocked.size >= 5000) unlocked.delete(unlocked.keys().next().value!);
    unlocked.set(token, { until: now + UNLOCK_MS, scope: scopeOf(req, tv) });
    return { token, source: row.source, backupSource: row.backupSource };
  });
  return pin;
}
