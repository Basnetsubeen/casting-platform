import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import type { DeviceManagerCall } from "./device-routes.js";
import { occupied } from "./guest-services/occupied.js";
import { zodMessage } from "./zod-message.js";

const ID = "cast-tests", AT_ONCE = 3, SAME = 5, DAY = 86_400_000;
const minute = z.number().int().min(0).max(1439);
const settings = z.object({ on: z.boolean(), from: minute, to: minute, every: z.union([z.literal(1), z.literal(7), z.literal(30)]) }).strict().refine((v) => v.to - v.from >= 30, "Allow at least 30 minutes, on the same day");
type Settings = z.infer<typeof settings>;
const START: Settings = { on: false, from: 11 * 60, to: 15 * 60, every: 1 };
type Row = { id: string; room: string | null; live: boolean; casting: boolean; test: { at: number } | null };
type Result = { ok: boolean; step: string | null };

/**
 * Casts a short clip in empty rooms, a few at a time, so a broken Chromecast is found before the next guest arrives.
 * A cast can switch the TV on, so it is off until the hotel chooses the hours.
 */
export function registerCastTests(app: FastifyInstance, db: PrismaClient, call: DeviceManagerCall, now: () => number = Date.now) {
  let row: string[] = [], held = "", busy: Promise<void> | null = null;
  const tried = new Map<string, number>();
  const read = async (): Promise<Settings> => { const p = settings.safeParse((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload); return p.success ? p.data : START; };
  const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  /** Rooms nobody is in, and whose Chromecast is idle and due. */
  async function due(s: Settings) {
    const t = now(), { status, body } = await call("GET", "casting/quality");
    if (status !== 200) return [];
    const [rooms, sessions] = await Promise.all([db.room.findMany({ where: { isActive: true } }), db.castSession.findMany({ where: { status: "ACTIVE", expiresAt: { gt: new Date(t) } }, select: { room: { select: { roomNumber: true } } } })]);
    const empty = new Set(rooms.filter((r) => !occupied(r)).map((r) => r.roomNumber));
    for (const c of sessions) empty.delete(c.room.roomNumber);
    const since = midnight(t) - (s.every - 1) * DAY;
    return (body as { devices: Row[] }).devices.filter((d) => d.live && !d.casting && d.room && empty.has(d.room) && Math.max(d.test?.at ?? 0, tried.get(d.id) ?? 0) < since)
      .sort((a, b) => (a.test?.at ?? 0) - (b.test?.at ?? 0));
  }
  async function pass() {
    const s = await read(), at = new Date(now()), m = at.getHours() * 60 + at.getMinutes(), today = String(midnight(now()));
    if (!s.on || m < s.from || m >= s.to || held === today) return;
    await Promise.all((await due(s)).slice(0, AT_ONCE).map(async (d) => {
      // Once a day whatever the answer, so a Chromecast that never finishes is not tried all afternoon.
      tried.set(d.id, now());
      const r = await call("POST", `casting/test/${encodeURIComponent(d.id)}`, {}, "schedule").catch(() => null);
      if (r?.status !== 200) return;
      const { ok, step } = r.body as Result;
      row = ok ? [] : [...row, step ?? ""].slice(-SAME);
      // Room after room failing alike is the internet or the server, not the Chromecasts. Testing on would only blame them.
      if (row.length === SAME && row.every((v) => v === row[0])) { held = today; row = []; app.log.warn({ step }, "Casting tests stopped for today: five rooms in a row failed the same way"); }
    }));
  }
  const run = () => (busy ??= pass().catch((error: unknown) => app.log.warn({ error }, "Casting tests could not run")).finally(() => { busy = null; }));

  app.get("/api/ops/cast-tests", { preHandler: requirePermission("devices.view") }, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const s = await read();
    return { ...s, held: held === String(midnight(now())), waiting: s.on ? await due(s).then((v) => v.length, () => null) : null };
  });
  app.put("/api/ops/cast-tests", { preHandler: requirePermission("devices.manage") }, async (req, reply) => {
    const b = settings.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload: b.data }, update: { payload: b.data } });
    held = "";
    return b.data;
  });
  return { run, start() { const timer = setInterval(() => void run(), 60_000); timer.unref(); app.addHook("onClose", async () => clearInterval(timer)); } };
}
