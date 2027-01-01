import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { zodMessage } from "./zod-message.js";

const ID = "record-keeping", DAY = 86_400_000, AT_ONCE = 5000;
// Data allowances look back a month and reports 90 days, so nothing shorter.
const settings = z.strictObject({ guests: z.number().int().min(90).max(3650), staff: z.number().int().min(90).max(3650) });
type Settings = z.infer<typeof settings>;
const FIRST: Settings = { guests: 365, staff: 730 };

/** Removes what is older than the hotel wants to keep, a few thousand at a time so nobody waits for it. Orders, films and Wi-Fi charges stay: they are bookkeeping. */
export async function clearOld(db: PrismaClient, keep: Settings, now = Date.now()) {
  const guests = new Date(now - keep.guests * DAY), staff = new Date(now - keep.staff * DAY), at = new Date(now);
  const all = async (some: () => Promise<number>) => { let sum = 0, n; do sum += n = await some(); while (n >= AT_ONCE); return sum; };
  return {
    // A code that still works may count every device it ever let in, or all the data they used.
    guests: await all(() => db.$executeRaw`DELETE FROM "WifiSession" WHERE id IN (SELECT s.id FROM "WifiSession" s WHERE s."endedAt" < ${guests}
        AND NOT EXISTS (SELECT 1 FROM "WifiCode" c JOIN "WifiPlan" p ON p.id = c."planId" WHERE c.id = s."codeId" AND c."revokedAt" IS NULL AND (c."validUntil" IS NULL OR c."validUntil" > ${at})
          AND (c."maxUses" IS NOT NULL OR c."dataMb" IS NOT NULL OR p."dataMb" IS NOT NULL)) LIMIT ${AT_ONCE})`)
      + await all(() => db.$executeRaw`DELETE FROM "CastSession" WHERE id IN (SELECT id FROM "CastSession" WHERE status <> 'ACTIVE' AND "createdAt" < ${guests} LIMIT ${AT_ONCE})`)
      + (await db.roomRequest.deleteMany({ where: { doneAt: { lt: guests } } })).count
      + (await db.roomMessage.deleteMany({ where: { sentAt: { lt: guests } } })).count,
    staff: await all(() => db.$executeRaw`DELETE FROM "AuditEvent" WHERE id IN (SELECT id FROM "AuditEvent" WHERE at < ${staff} LIMIT ${AT_ONCE})`),
  };
}

/** Once a day, and never on the day it starts or the moment someone shortens the time, so a slip can be put right. */
export function clearDaily(db: PrismaClient, load: () => Settings | Promise<Settings>, now: () => number = Date.now) {
  let last = new Date(now()).toISOString().slice(0, 10);
  return async function round() {
    const today = new Date(now()).toISOString().slice(0, 10);
    if (last === today) return null;
    const gone = await clearOld(db, await load(), now());
    last = today;
    if (gone.guests || gone.staff) await db.auditEvent.create({ data: { username: "Aurora", method: "AUTO", route: "/ops/record-keeping", target: `Cleared ${gone.guests} guest and ${gone.staff} staff records past their time`, status: 200 } });
    return gone;
  };
}

/** How long the hub keeps its own audit log. */
export function auditDays(value?: string) {
  const days = settings.shape.staff.safeParse(Number(value || FIRST.staff));
  if (!days.success) throw Error("Set FLEET_AUDIT_DAYS to between 90 and 3650 days.");
  return { ...FIRST, staff: days.data };
}

export function registerRecordKeeping(app: FastifyInstance, db: PrismaClient, now: () => number = Date.now) {
  const load = async (): Promise<Settings> => ({ ...FIRST, ...((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as Partial<Settings> | undefined) });
  app.get("/api/ops/record-keeping", { preHandler: requirePermission("system.view") }, async () => {
    const [keep, guest, staff] = await Promise.all([load(), db.wifiSession.findFirst({ orderBy: { startedAt: "asc" }, select: { startedAt: true } }), db.auditEvent.findFirst({ orderBy: { at: "asc" }, select: { at: true } })]);
    return { ...keep, oldest: { guests: guest?.startedAt ?? null, staff: staff?.at ?? null } };
  });
  app.put("/api/ops/record-keeping", { preHandler: requirePermission("config.manage") }, async (req, reply) => {
    const sent = settings.safeParse(req.body);
    if (!sent.success) return reply.badRequest(zodMessage(sent.error));
    await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload: sent.data }, update: { payload: sent.data } });
    return sent.data;
  });

  return clearDaily(db, load, now);
}
