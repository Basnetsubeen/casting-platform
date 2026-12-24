import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Reading } from "./alerts/checks.js";
import { requirePermission } from "./auth.js";
import { localDay } from "./wifi.js";
import { zodMessage } from "./zod-message.js";

const ID = "availability", DAY = 86_400_000, KEEP = 400 * DAY;
/** Minutes between two checks. */
const EVERY = { service: 0.5, equipment: 1 } as const;
const percent = z.number().min(50).max(100);
const goals = z.strictObject({ target: percent, targets: z.record(z.string().min(1).max(80), percent).refine((t) => Object.keys(t).length <= 500) });
export type EquipmentDays = { items: { id: string; name: string }[]; days: Record<string, [day: string, checks: number, answered: number][]> };
export type Item = {
  id: string; name: string; kind: keyof typeof EVERY; target: number;
  /** Of the time it was checked. Null when nobody could tell. */
  percent: number | null; met: boolean | null; checked: number; downMinutes: number; allowedMinutes: number; days: [day: string, percent: number | null][];
};

/** Adds one round of checks to its day. */
export async function recordServices(db: PrismaClient, services: Pick<Reading, "id" | "name" | "state">[], now = Date.now()) {
  if (!services.length) return;
  const day = localDay(new Date(now)), one = (yes: boolean) => (yes ? 1 : 0);
  const rows = services.map((s) => Prisma.sql`(${day},${s.id},${s.name},${one(s.state === "up" || s.state === "warning")},${one(s.state === "down")},${one(s.state === "unknown")})`);
  await db.$executeRaw`INSERT INTO "ServiceDay" ("day","service","name","up","down","unknown") VALUES ${Prisma.join(rows)}
    ON CONFLICT ("day","service") DO UPDATE SET "name"=excluded."name", "up"="ServiceDay"."up"+excluded."up", "down"="ServiceDay"."down"+excluded."down", "unknown"="ServiceDay"."unknown"+excluded."unknown"`;
}

const load = async (db: PrismaClient): Promise<z.infer<typeof goals>> => goals.safeParse((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload).data ?? { target: 99.5, targets: {} };
/** Rounded down, so 99.996 never reads as 100. */
const share = (up: number, down: number) => (up + down ? Math.floor((up / (up + down)) * 10_000) / 100 : null);
const cents = (v: number) => Math.round(v * 100) / 100;

/** How every service, switch and access point did between two midnights, next to its target. Misses come first. */
export async function readAvailability(db: PrismaClient, equipment: () => Promise<EquipmentDays>, from: Date, to: Date, now = Date.now()) {
  const first = localDay(from), last = localDay(new Date(+to - 1)), inside = (d: string) => d >= first && d <= last;
  const [goal, rows, gear] = await Promise.all([load(db), db.serviceDay.findMany({ where: { day: { gte: first, lte: last } }, orderBy: { day: "asc" } }), equipment().catch(() => null)]);
  const all = new Map<string, { name: string; kind: Item["kind"]; days: [string, number, number][] }>();
  for (const r of rows) { const s = all.get(r.service) ?? { name: r.name, kind: "service", days: [] }; s.name = r.name; s.days.push([r.day, r.up, r.down]); all.set(r.service, s); }
  for (const g of gear?.items ?? []) all.set(g.id, { name: g.name, kind: "equipment", days: (gear!.days[g.id] ?? []).filter(([d]) => inside(d)).map(([d, checks, ok]): [string, number, number] => [d, ok, checks - ok]).sort((a, b) => a[0].localeCompare(b[0])) });
  const items = [...all].map(([id, s]): Item => {
    const up = s.days.reduce((n, d) => n + d[1], 0), down = s.days.reduce((n, d) => n + d[2], 0), target = goal.targets[id] ?? goal.target, every = EVERY[s.kind], whole = (Math.min(+to, now) - +from) / 60_000 / every;
    return { id, name: s.name, kind: s.kind, target, percent: share(up, down), met: up + down ? (up / (up + down)) * 100 >= target : null, checked: whole > 0 ? Math.min(100, Math.round(((up + down) / whole) * 100)) : 0,
      downMinutes: cents(down * every), allowedMinutes: cents((up + down) * every * (1 - target / 100)), days: s.days.map(([d, a, b]) => [d, share(a, b)]) };
  });
  const rank = (i: Item) => (i.met === false ? 0 : i.met ? 1 : 2);
  // Equipment that couldn't be asked about is said, not left out in silence.
  return { target: goal.target, targets: goal.targets, equipment: !!gear, items: items.sort((a, b) => rank(a) - rank(b) || (a.percent ?? 0) - (b.percent ?? 0) || a.name.localeCompare(b.name)) };
}

export function registerAvailability(app: FastifyInstance, db: PrismaClient, equipment: () => Promise<EquipmentDays>, clock = Date.now) {
  let pruned = "";
  app.get("/api/ops/availability", { preHandler: requirePermission("system.view") }, async (req, reply) => {
    const q = z.object({ days: z.coerce.number().int().min(1).max(366).default(30) }).safeParse(req.query);
    if (!q.success) return reply.badRequest(zodMessage(q.error));
    reply.header("Cache-Control", "no-store");
    const now = new Date(clock()), day = (back: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    return readAvailability(db, equipment, day(q.data.days - 1), day(-1), +now);
  });
  app.put("/api/ops/availability/targets", { preHandler: requirePermission("config.manage") }, async (req, reply) => {
    const b = goals.safeParse(req.body);
    if (!b.success) return reply.badRequest("A target is a percentage from 50 to 100.");
    await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload: b.data }, update: { payload: b.data } });
    return b.data;
  });
  /** Called after each monitoring round. Never throws, because the checks must go on. */
  return { record: async (services: Reading[]) => {
    const now = clock(), today = localDay(new Date(now));
    try {
      await recordServices(db, services, now);
      if (pruned !== today) { await db.serviceDay.deleteMany({ where: { day: { lt: localDay(new Date(now - KEEP)) } } }); pruned = today; }
    } catch (error) { app.log.warn({ error }, "Could not record the availability of the services"); }
  } };
}
