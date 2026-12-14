import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { nanoid } from "nanoid";
import { z } from "zod";
import { AttemptLimiter } from "./attempt-limiter.js";
import { fromGuestWifi } from "./guest-network.js";

const pair = z.object({
  roomNumber: z.string().trim().min(1).max(128),
  pairingCode: z.string().regex(/^\d{4}$/),
  guestDeviceId: z.string().min(4).max(256),
});

export type GuestProxyJwtPayload = {
  sid: string; gdid: string; roomNumber: string; scope: "cast:proxy"; stay?: string;
};

export function registerCastPairing(app: FastifyInstance, db: PrismaClient, options: {
  sessionTtlMinutes: number; castingProxyUrl: string; proxySharedSecret: string;
  rotateCodeByRoomNumber: (room: string) => Promise<{ pairingCode: string; pairingCodeUntil: Date }>;
}) {
  const failures = new AttemptLimiter(10, 10 * 60_000);
  app.get("/api/rooms/:roomNumber/pairing-code", async (req, reply) => {
    reply.header("cache-control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden("Scan the code on your room TV.");
    const { roomNumber } = req.params as { roomNumber: string };
    const room = await db.room.findUnique({ where: { roomNumber } });
    if (!room) return reply.notFound("Room not found");
    if (!room.isActive) return reply.forbidden("Room is inactive");
    const code = room.pairingCodeUntil.getTime() <= Date.now()
      ? await options.rotateCodeByRoomNumber(roomNumber) : room;
    return { roomNumber, pairingCode: code.pairingCode, expiresAt: code.pairingCodeUntil };
  });

  app.post("/api/pair", async (req, reply) => {
    reply.header("cache-control", "no-store");
    const parsed = pair.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Enter the room number and four digits shown on the TV.");
    if (failures.blocked(req.ip)) return reply.tooManyRequests("Too many tries. Wait a few minutes and scan the TV code again.");
    const { roomNumber, pairingCode, guestDeviceId } = parsed.data;
    // Codes repeat across a large property. Never select a room by code alone.
    const room = await db.room.findFirst({
      where: { roomNumber, pairingCode, isActive: true, pairingCodeUntil: { gt: new Date() } },
      select: { id: true, chromecastIp: true, stayId: true },
    });
    if (!room) {
      failures.fail(req.ip);
      return reply.unauthorized("Check the room number and scan the latest code on the TV.");
    }
    const guestSessionId = nanoid(16);
    const expiresAt = new Date(Date.now() + options.sessionTtlMinutes * 60_000);
    await db.castSession.create({ data: { guestDeviceId, guestSessionId, roomId: room.id, expiresAt } });
    try {
      const res = await fetch(options.castingProxyUrl + "/api/proxy/register", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json", "x-proxy-secret": options.proxySharedSecret },
        body: JSON.stringify({ guestSessionId, roomNumber, chromecastIp: room.chromecastIp }),
      });
      await res.body?.cancel();
      if (!res.ok) throw Error("Registration rejected");
      // A checkout, reset or receiver change may have completed during registration.
      const active = await db.castSession.findFirst({
        where: { guestSessionId, status: "ACTIVE", expiresAt: { gt: new Date() },
          room: { isActive: true, roomNumber, stayId: room.stayId, pairingCode, chromecastIp: room.chromecastIp } },
        select: { id: true },
      });
      if (!active) throw Error("Room changed");
    } catch {
      await db.castSession.updateMany({ where: { guestSessionId, status: "ACTIVE" },
        data: { status: "TERMINATED", endedAt: new Date() } });
      req.log.warn("Cast registration unavailable or room changed");
      return reply.serviceUnavailable("Could not confirm your room TV. Scan the latest TV code and try again.");
    }
    const proxyToken = app.jwt.sign({
      sid: guestSessionId, gdid: guestDeviceId, roomNumber, scope: "cast:proxy", stay: room.stayId,
    } satisfies GuestProxyJwtPayload, { expiresIn: options.sessionTtlMinutes * 60 });
    return reply.code(201).send({ message: "Pairing successful", guestSessionId, guestDeviceId,
      proxyToken, roomNumber, chromecastIp: room.chromecastIp, expiresAt });
  });
}
