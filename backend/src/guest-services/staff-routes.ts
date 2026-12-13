import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { occupied } from "./occupied.js";
import { setWake, validWakeTime, wakeState } from "./wake.js";

const message = z.object({ title: z.string().trim().min(1).max(60), body: z.string().trim().min(1).max(500) }).strict();
const surveyBody = z.object({ title: z.string().trim().min(1).max(80),
  questions: z.array(z.string().trim().min(1).max(120)).min(1).max(5), isActive: z.boolean() }).strict();
const DAY = 86_400_000;

export function registerGuestStaffRoutes(app: FastifyInstance, db: PrismaClient) {
  const content = { preHandler: requirePermission("content.manage") };
  const guests = { preHandler: requirePermission("guests.manage") };
  const noStore = (reply: FastifyReply) => void reply.header("Cache-Control", "no-store");
  const roomNo = (req: { params: unknown }) => (req.params as { room: string }).room;

  // Request options
  app.get("/api/ops/request-options", content, async (_req, reply) => {
    noStore(reply);
    return db.requestOption.findMany({ orderBy: [{ sortOrder: "asc" }, { title: "asc" }], select: { id: true, title: true, sortOrder: true, isActive: true } });
  });

  app.post("/api/ops/request-options", content, async (req, reply) => {
    const body = z.object({ title: z.string().trim().min(1).max(60) }).strict().safeParse(req.body);
    if (!body.success) return reply.badRequest("Enter a request name (1 to 60 characters).");
    const last = await db.requestOption.findFirst({ orderBy: { sortOrder: "desc" } });
    try {
      noStore(reply);
      return await db.requestOption.create({ data: { title: body.data.title, sortOrder: (last?.sortOrder ?? -1) + 1 } });
    } catch (err) {
      if ((err as { code?: string }).code === "P2002") return reply.conflict("That request already exists.");
      throw err;
    }
  });

  app.put("/api/ops/request-options/:id", content, async (req, reply) => {
    const body = z.object({ title: z.string().trim().min(1).max(60).optional(), sortOrder: z.number().int().optional(),
      isActive: z.boolean().optional() }).strict().safeParse(req.body);
    if (!body.success) return reply.badRequest("Check the request details.");
    try {
      noStore(reply);
      return await db.requestOption.update({ where: { id: (req.params as { id: string }).id }, data: body.data });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "P2002") return reply.conflict("That request already exists.");
      if (code === "P2025") return reply.notFound("Request not found.");
      throw err;
    }
  });

  app.delete("/api/ops/request-options/:id", content, async (req, reply) => {
    await db.requestOption.deleteMany({ where: { id: (req.params as { id: string }).id } });
    return reply.code(204).send();
  });

  // Messages
  app.post("/api/ops/rooms/:room/messages", guests, async (req, reply) => {
    const body = message.safeParse(req.body);
    if (!body.success) return reply.badRequest("Enter a title (up to 60 characters) and a message (up to 500).");
    const room = await db.room.findUnique({ where: { roomNumber: roomNo(req) } });
    if (!room || !occupied(room)) return reply.notFound("Room unavailable.");
    noStore(reply);
    return db.roomMessage.create({ data: { roomId: room.id, ...body.data, sentBy: req.account!.username } });
  });

  app.post("/api/ops/messages/occupied", guests, async (req, reply) => {
    const body = message.safeParse(req.body);
    if (!body.success) return reply.badRequest("Enter a title (up to 60 characters) and a message (up to 500).");
    const rooms = (await db.room.findMany({ where: { isActive: true } })).filter(occupied);
    if (!rooms.length) return reply.conflict("No occupied rooms.");
    await db.roomMessage.createMany({ data: rooms.map(r => ({ roomId: r.id, ...body.data, sentBy: req.account!.username })) });
    noStore(reply);
    return { sent: rooms.length };
  });

  app.get("/api/ops/rooms/:room/messages", guests, async (req, reply) => {
    const room = await db.room.findUnique({ where: { roomNumber: roomNo(req) } });
    if (!room) return reply.notFound("Room unavailable.");
    noStore(reply);
    return db.roomMessage.findMany({ where: { roomId: room.id }, orderBy: { sentAt: "desc" }, take: 20 });
  });

  // Wake-up calls
  app.get("/api/ops/wake-ups", guests, async (_req, reply) => {
    const now = new Date();
    const rows = (await db.wakeUpCall.findMany({ include: { room: { select: { roomNumber: true } } }, orderBy: { at: "asc" } }))
      .map(c => ({ room: c.room.roomNumber, at: c.at, setBy: c.setBy, snoozedUntil: c.snoozedUntil,
        state: wakeState(c, now), handled: Boolean(c.handledAt) }));
    const row = ({ handled: _h, ...r }: (typeof rows)[number]) => r;
    noStore(reply);
    return { upcoming: rows.filter(r => r.state === "upcoming" || r.state === "ringing").map(row),
      missed: rows.filter(r => r.state === "missed" && !r.handled).map(row) };
  });

  app.put("/api/ops/rooms/:room/wake-up", guests, async (req, reply) => {
    const body = z.object({ at: z.string().datetime().nullable() }).strict().safeParse(req.body);
    if (!body.success) return reply.badRequest("Choose a time within the next day.");
    const room = await db.room.findUnique({ where: { roomNumber: roomNo(req) } });
    const at = body.data.at ? new Date(body.data.at) : null;
    // Clearing stays allowed on any active room so staff can remove a leftover call.
    if (!room?.isActive || (at && !occupied(room))) return reply.notFound("Room unavailable.");
    const now = new Date();
    if (at && !validWakeTime(at, now)) return reply.badRequest("Choose a time within the next day.");
    await db.$transaction(tx => setWake(tx, room.id, at, "staff", now));
    return reply.code(204).send();
  });

  app.post("/api/ops/rooms/:room/wake-up/handled", guests, async (req, reply) => {
    const room = await db.room.findUnique({ where: { roomNumber: roomNo(req) } });
    const done = room && await db.wakeUpCall.updateMany({ where: { roomId: room.id }, data: { handledAt: new Date() } });
    if (!done?.count) return reply.notFound("No wake-up call.");
    return reply.code(204).send();
  });

  // Survey
  const currentSurvey = async () =>
    await db.survey.findFirst({ where: { isActive: true }, orderBy: { createdAt: "desc" } })
    ?? await db.survey.findFirst({ orderBy: { createdAt: "desc" } });
  const questionsOf = (s: { questions: unknown }) => s.questions as string[];
  const publicSurvey = (s: { id: string; title: string; questions: unknown; isActive: boolean }) =>
    ({ id: s.id, title: s.title, questions: questionsOf(s), isActive: s.isActive });

  app.get("/api/ops/survey", content, async (_req, reply) => {
    const survey = await currentSurvey();
    noStore(reply);
    if (!survey) return { survey: null, results: { responses: 0, averages: [] } };
    const rows = await db.surveyResponse.findMany({ where: { surveyId: survey.id, createdAt: { gte: new Date(Date.now() - 30 * DAY) } },
      select: { answers: true } });
    const averages = questionsOf(survey).map((_, i) => {
      const scores = rows.map(r => (r.answers as number[])[i]).filter(n => typeof n === "number" && n > 0);
      return scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length * 10) / 10 : null;
    });
    return { survey: publicSurvey(survey), results: { responses: rows.length, averages } };
  });

  app.put("/api/ops/survey", content, async (req, reply) => {
    const body = surveyBody.safeParse(req.body);
    if (!body.success) return reply.badRequest("Enter a title and 1 to 5 questions.");
    const { title, questions, isActive } = body.data;
    const current = await currentSurvey();
    noStore(reply);
    // New questions start a new survey so old and new answers never mix.
    if (current && JSON.stringify(questionsOf(current)) === JSON.stringify(questions)) {
      return publicSurvey(await db.survey.update({ where: { id: current.id }, data: { title, isActive } }));
    }
    return publicSurvey(await db.$transaction(async tx => {
      await tx.survey.updateMany({ where: { isActive: true }, data: { isActive: false } });
      return tx.survey.create({ data: { title, questions, isActive } });
    }));
  });
}
