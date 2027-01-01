import { minuteOfDay as minute } from "./hotel-time.js";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { configRevision, conflictMessage, staleConfig } from "./config-revision.js";
import { zodMessage } from "./zod-message.js";

const ID = "socket-hours", MIN = 60_000;
const once = (list: unknown[]) => new Set(list).size === list.length;
const hours = z.strictObject({
  name: z.string().trim().min(1, "Give the timetable a name").max(80), on: z.boolean(),
  equipment: z.string().min(1, "Choose a switch").max(80), sockets: z.array(z.string().min(1).max(200)).min(1, "Choose at least one socket").max(100).refine(once, "Each socket can be chosen once"),
  /** 0 is Sunday. A night counts as the day it starts on. */ days: z.array(z.number().int().min(0).max(6)).min(1, "Choose at least one day").max(7).refine(once, "Each day can be chosen once"),
  from: minute, to: minute,
});
const body = z.strictObject({ list: z.array(hours).max(30, "At most 30 timetables") });
export type Hours = z.infer<typeof hours>;
type Socket = { equipment: string; name: string };
type Said = Socket & { off: boolean; why?: string };

/** In this server's time, which is the hotel's. */
export function offNow({ on, days, from, to }: Hours, now: Date): boolean {
  const m = now.getHours() * 60 + now.getMinutes(), today = days.includes(now.getDay()), yesterday = days.includes((now.getDay() + 6) % 7);
  return on && (from < to ? today && m >= from && m < to : (today && m >= from) || (yesterday && m < to));
}

/**
 * Sockets in meeting rooms, offices and at desks that are only on when someone should use them. The device service
 * switches them, and switches them on again when it hears nothing from here for a quarter of an hour.
 */
export function registerSocketHours(app: FastifyInstance, db: PrismaClient, rest: (off: Socket[]) => Promise<{ sockets: Said[] }>, now: () => Date = () => new Date()) {
  const load = async (): Promise<Hours[]> => { const row = await db.siteConfig.findUnique({ where: { id: ID } }); return row ? body.parse(row.payload).list : []; };
  // `settled`: no timetable is left and every socket came on again, so there is nothing to say.
  let sockets: Said[] = [], problem: string | null = null, settled = true, queue: Promise<unknown> = Promise.resolve();
  const round = () => { const run = queue.then(async () => {
    const list = await load();
    if (!list.length && settled) return;
    const off = new Map(list.filter((h) => offNow(h, now())).flatMap((h) => h.sockets.map((name) => [h.equipment + "/" + name, { equipment: h.equipment, name }])));
    settled = false;
    try { ({ sockets } = await rest([...off.values()])); problem = null; settled = !list.length && !sockets.length; } catch (error) { problem = (error as Error).message; }
  }); queue = run.catch(() => undefined); return run; };

  const may = { preHandler: requirePermission("network.manage") }, root = "/api/ops/socket-hours";
  const view = async () => { const list = await load(); return { list, sockets, problem, revision: configRevision(list) }; };
  app.get(root, may, async (_req, reply) => reply.header("Cache-Control", "no-store").send(await view()));
  app.put(root, may, async (req, reply) => {
    const b = body.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (staleConfig(req, configRevision(await load()))) return reply.conflict(conflictMessage);
    await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload: b.data }, update: { payload: b.data } });
    settled = false; await round();
    return view();
  });
  return { round, start() { setInterval(() => void round().catch((error: unknown) => app.log.warn({ error }, "The socket timetable could not be followed")), MIN).unref(); } };
}
