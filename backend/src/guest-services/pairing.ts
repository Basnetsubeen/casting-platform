import { randomBytes, randomInt } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AttemptLimiter } from "../attempt-limiter.js";
import { requirePermission } from "../auth.js";
import { fromGuestWifi } from "../guest-network.js";
import { hashToken } from "./token.js";

export function registerTvPairing(app: FastifyInstance, db: PrismaClient) {
  const attempts = new AttemptLimiter(12, 60_000);
  const everyone = new AttemptLimiter(30, 60_000); // caps guessing spread across many IPs

  app.post("/api/ops/rooms/:room/tvs", { preHandler: requirePermission("tablets.manage") }, async (req, reply) => {
    const body = z.object({ label: z.string().min(1).max(40) }).strict().safeParse(req.body);
    if (!body.success) return reply.badRequest("Enter a name for the TV (1 to 40 characters).");
    const room = await db.room.findUnique({ where: { roomNumber: (req.params as { room: string }).room } });
    if (!room?.isActive) return reply.notFound("Room unavailable.");
    await db.roomTv.deleteMany({ where: { roomId: room.id, tokenHash: null, codeUntil: { lt: new Date() } } });
    const codeUntil = new Date(Date.now() + 600_000);
    for (let attempt = 0; ; attempt++) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      try {
        const tv = await db.roomTv.create({ data: { roomId: room.id, label: body.data.label, codeHash: hashToken(code), codeUntil } });
        reply.header("Cache-Control", "no-store");
        return { id: tv.id, code, codeUntil };
      } catch (err) {
        if ((err as { code?: string }).code !== "P2002" || attempt >= 2) throw err; // code collided with another live one
      }
    }
  });

  app.delete("/api/ops/room-tvs/:id", { preHandler: requirePermission("tablets.manage") }, async (req, reply) => {
    await db.roomTv.deleteMany({ where: { id: (req.params as { id: string }).id } });
    return reply.code(204).send();
  });

  app.post("/api/tv/pair", async (req, reply) => {
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    if (attempts.blocked(req.ip) || everyone.blocked("all")) return reply.tooManyRequests("Try again in a minute.");
    const parsed = z.object({ code: z.string().regex(/^[0-9]{6}$/) }).strict().safeParse(req.body);
    const token = randomBytes(32).toString("hex");
    const now = new Date();
    const result = parsed.success && await db.roomTv.updateMany({
      where: { codeHash: hashToken(parsed.data.code), codeUntil: { gt: now }, tokenHash: null, room: { isActive: true } },
      data: { codeHash: null, codeUntil: null, tokenHash: hashToken(token), pairedAt: now, lastSeen: now },
    });
    const tv = result && result.count ? await db.roomTv.findUnique({ where: { tokenHash: hashToken(token) }, include: { room: true } }) : null;
    if (!tv) {
      attempts.fail(req.ip);
      everyone.fail("all");
      return reply.badRequest("The setup code is invalid, used or expired.");
    }
    reply.header("Cache-Control", "no-store");
    return { token, room: tv.room.roomNumber, label: tv.label };
  });
}
