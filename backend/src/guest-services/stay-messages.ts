import type { PrismaClient, Room } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { zodMessage } from "../zod-message.js";
import { messageFor } from "./messages.js";
import { occupied } from "./occupied.js";

const MOMENTS = ["EVENING", "BEFORE_LEAVING", "LEAVING_DAY"] as const;
export type Moment = (typeof MOMENTS)[number];
/** A server that was off at the chosen time still sends within two hours. Later, the text would no longer fit. */
const LATE_MINUTES = 120;
const KEEP_MS = 30 * 86_400_000;

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
const plus = (d: Date, days: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);

/** Whether a guest gets it now, by the hotel's clock. Without a departure date only the evening message fits. */
export function dueNow(m: { moment: string; atMinute: number }, room: Pick<Room, "guestDeparture">, now: Date): boolean {
  const late = now.getHours() * 60 + now.getMinutes() - m.atMinute;
  if (late < 0 || late >= LATE_MINUTES) return false;
  const leaves = room.guestDeparture && dayKey(room.guestDeparture);
  if (m.moment === "EVENING") return leaves !== dayKey(now);
  return leaves === dayKey(m.moment === "LEAVING_DAY" ? now : plus(now, 1));
}

const body = z.object({
  name: z.string().trim().min(1, "Enter a name").max(60), moment: z.enum(MOMENTS), atMinute: z.number().int().min(0).max(1439),
  title: z.string().trim().min(1, "Enter a title").max(60), body: z.string().trim().min(1, "Enter a message").max(500), isActive: z.boolean(),
}).strict();

/** Sends each message once per stay and day, even when two passes overlap or the server restarts. */
export async function sendDue(db: PrismaClient, now = new Date()): Promise<number> {
  const messages = await db.stayMessage.findMany({ where: { isActive: true } });
  if (!messages.length) return 0;
  const rooms = (await db.room.findMany({ where: { isActive: true, meeting: false } })).filter(occupied);
  let sent = 0;
  for (const m of messages) for (const r of rooms) if (dueNow(m, r, now)) {
    const { count } = await db.$transaction(async (tx) => {
      const first = await tx.stayMessageSent.createMany({ data: [{ messageId: m.id, stayId: r.stayId, day: dayKey(now) }], skipDuplicates: true });
      if (first.count) await tx.roomMessage.create({ data: messageFor(r, m, "Automatic") });
      return first;
    });
    sent += count;
  }
  return sent;
}

export function registerStayMessages(app: FastifyInstance, db: PrismaClient) {
  const desk = { preHandler: requirePermission("guests.manage") };
  const id = (req: { params: unknown }) => (req.params as { id: string }).id;
  app.get("/api/ops/stay-messages", desk, async () => {
    const [rows, sent] = await Promise.all([db.stayMessage.findMany({ orderBy: [{ moment: "asc" }, { atMinute: "asc" }] }),
      db.stayMessageSent.groupBy({ by: ["messageId"], _count: true, where: { sentAt: { gte: new Date(Date.now() - 7 * 86_400_000) } } })]);
    return rows.map((r) => ({ ...r, sentThisWeek: sent.find((s) => s.messageId === r.id)?._count ?? 0 }));
  });
  app.post("/api/ops/stay-messages", desk, async (req, reply) => {
    const b = body.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (await db.stayMessage.count() >= 20) return reply.conflict("Twenty automatic messages is the most.");
    return reply.code(201).send(await db.stayMessage.create({ data: b.data }));
  });
  app.put("/api/ops/stay-messages/:id", desk, async (req, reply) => {
    const b = body.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    const { count } = await db.stayMessage.updateMany({ where: { id: id(req) }, data: b.data });
    return count ? reply.code(204).send() : reply.notFound("It was removed. Reload the page.");
  });
  app.delete("/api/ops/stay-messages/:id", desk, async (req, reply) => {
    await db.stayMessage.deleteMany({ where: { id: id(req) } });
    return reply.code(204).send();
  });

  let timer: NodeJS.Timeout | null = null, running = false;
  app.addHook("onReady", async () => {
    timer = setInterval(() => {
      if (running) return;
      running = true;
      const old = new Date(Date.now() - KEEP_MS);
      void sendDue(db)
        .then(() => Promise.all([db.stayMessageSent.deleteMany({ where: { sentAt: { lt: old } } }), db.roomCheckOut.deleteMany({ where: { askedAt: { lt: old } } })]))
        .catch(() => app.log.warn("Automatic guest messages could not be sent"))
        .finally(() => { running = false; });
    }, 60_000);
    timer.unref();
  });
  app.addHook("onClose", async () => { if (timer) clearInterval(timer); });
}
