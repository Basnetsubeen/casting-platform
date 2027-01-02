import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { roomTvFor } from "./guest-services/token.js";
import { pendingScreen, pendingScreens, turnoverMessage } from "./guest-services/turnover.js";
import { nanoid } from "nanoid";
import { z } from "zod";
import { AttemptLimiter } from "./attempt-limiter.js";
import { fromGuestWifi } from "./guest-network.js";
import type { CastGate } from "./meeting-casting.js";
import { hotelWebsite } from "./hotel-website.js";

const pair = z.object({
  roomNumber: z.string().trim().min(1).max(128),
  pairingCode: z.string().regex(/^\d{4}$/),
  discoveryReceipt: z.literal(true).optional(),
  guestDeviceId: z.string().min(4).max(256),
});

export type GuestProxyJwtPayload = {
  sid: string; gdid: string; roomNumber: string; scope: "cast:proxy"; stay: string; receiver: string; receipt?: true;
};

export type RotateCode = (room: string) => Promise<{ pairingCode: string; pairingCodeUntil: Date }>;
/** The code phones pair with now. An old one is replaced first. */
export const currentCode = async (room: { roomNumber: string; pairingCode: string; pairingCodeUntil: Date }, rotate: RotateCode, now = Date.now()) =>
  room.pairingCodeUntil.getTime() <= now ? rotate(room.roomNumber) : room;

export function registerCastPairing(app: FastifyInstance, db: PrismaClient, options: {
  sessionTtlMinutes: number; castingProxyUrl: string; proxySharedSecret: string;
  rotateCodeByRoomNumber: RotateCode;
  gate?: CastGate; tell?: (ip: string, what: "codes") => void;
}) {
  type SessionRequest = FastifyRequest<{ Params: { guestSessionId: string }; Querystring: { guestDeviceId?: string; retry?:string } }>;
  function proof(req: SessionRequest) {
    const { guestSessionId } = req.params;
    const device = req.query.guestDeviceId ?? req.headers["x-guest-device-id"];
    const auth = req.headers.authorization;
    if (!auth?.startsWith("Bearer ") || typeof device !== "string")
      throw app.httpErrors.unauthorized("Missing discovery credentials");
    let claim: GuestProxyJwtPayload;
    try {
      claim = app.jwt.verify<GuestProxyJwtPayload>(auth.slice(7));
    } catch {
      throw app.httpErrors.unauthorized("Invalid proxy token");
    }
    if (claim.scope !== "cast:proxy" || claim.sid !== guestSessionId || claim.gdid !== device)
      throw app.httpErrors.forbidden("Proxy token/session mismatch");
    return { guestSessionId, device, claim };
  }

  // A retry after a lost response is safe. Never terminate another phone or a subsequent stay.
  app.post("/api/sessions/:guestSessionId/end", async (req: SessionRequest, reply) => {
    reply.header("cache-control", "no-store");
    const { guestSessionId, device, claim } = proof(req);
    await db.castSession.updateMany({
      where: { guestSessionId, guestDeviceId: device, status: "ACTIVE",
        room: { roomNumber: claim.roomNumber, stayId: claim.stay, chromecastIp: claim.receiver } },
      data: { status: "TERMINATED", endedAt: new Date() },
    });
    app.experience?.cancel("cast",guestSessionId);
    app.experience?.cancel("launch",guestSessionId);
    return reply.code(204).send();
  });

  const receipt = "/api/sessions/:guestSessionId/discovered";
  for (const path of ["/api/sessions/:guestSessionId", "/api/sessions/:guestSessionId/authorize-proxy", receipt]) {
    app.route({ method: path === receipt ? "POST" : "GET", url: path, handler: async (req: SessionRequest, reply) => {
      reply.header("cache-control", "no-store");
      const { guestSessionId, device, claim } = proof(req);
      const session = await db.castSession.findUnique({
        where: { guestSessionId, room: { tvs: { none: pendingScreen } } },
        select: { stayId: true, wifiSessionId: true, receiver: true, expiresAt: true, guestDeviceId: true, status: true,
          room: { select: { meeting: true, isActive: true, roomNumber: true, stayId: true, chromecastIp: true } } },
      });
      if (!session || session.status !== "ACTIVE" || session.expiresAt.getTime() <= Date.now() ||
          session.stayId !== claim.stay || (session.receiver && session.receiver !== claim.receiver) ||
          session.guestDeviceId !== device || !session.room.isActive || session.room.stayId !== claim.stay ||
          session.room.roomNumber !== claim.roomNumber || session.room.chromecastIp !== claim.receiver)
      {
        app.experience?.cancel("cast",guestSessionId);
        app.experience?.cancel("launch",guestSessionId);
        return reply.unauthorized("Session expired or invalid");
      }
      if (app.isolation) {
        const viaProxy = path.endsWith("/authorize-proxy") && !fromGuestWifi(req.ip) && options.proxySharedSecret &&
          req.headers["x-proxy-secret"] === options.proxySharedSecret;
        const source = viaProxy ? req.headers["x-cast-client-ip"] : req.ip;
        if (typeof source !== "string" ||
            !await app.isolation.binding(source, claim.roomNumber, session.room.meeting, session.wifiSessionId) ||
            !await app.isolation.unique(claim.roomNumber, claim.receiver))
          return reply.forbidden("This session is unavailable on this device.");
      }
      const mapping = { roomNumber: session.room.roomNumber, chromecastIp: session.room.chromecastIp };
      // New clients confirm the room mapping only after the proxy response reaches the phone.
      if (path === receipt) {
        const seen = z.object({ roomNumber: z.string(), chromecastIp: z.string(), retried: z.boolean() }).safeParse(req.body);
        if (!claim.receipt || !seen.success || seen.data.roomNumber !== mapping.roomNumber ||
            seen.data.chromecastIp !== mapping.chromecastIp) return reply.forbidden("Discovery mismatch");
        if (seen.data.retried) app.experience?.markRetried("cast", guestSessionId);
        app.experience?.finish("cast", guestSessionId);
        return reply.code(204).send();
      }
      if (!claim.receipt && path.endsWith("/authorize-proxy")) {
        if (req.query.retry==="1") app.experience?.markRetried("cast",guestSessionId);
        app.experience?.finish("cast",guestSessionId);
      }
      return path.endsWith("/authorize-proxy") ? { authorized: true, ...mapping, expiresAt: session.expiresAt }
        : { guestSessionId, guestDeviceId: device, ...mapping };
    } });
  }

  const failures = new AttemptLimiter(10, 10 * 60_000);
  app.get("/api/rooms/:roomNumber/pairing-code", async (req, reply) => {
    reply.header("cache-control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden("Scan the code on your room TV.");
    const { roomNumber } = req.params as { roomNumber: string };
    const gate = await options.gate?.(roomNumber);
    if (gate && !gate.open) return reply.conflict(gate.message);
    const room = await db.room.findUnique({ where: { roomNumber }, include: { tvs: pendingScreens, _count: { select: { tvs:{where:{tokenHash:{not:null}}} } } } });
    if (!room) return reply.notFound("Room not found");
    if (!room.isActive) return reply.forbidden("Room is inactive");
    if (room.tvs.length) return reply.conflict(turnoverMessage);
    if (room._count.tvs) {
      const screen = await roomTvFor(db, req);
      if (!screen || screen.tv.resetId || screen.room.id !== room.id || screen.room.stayId !== room.stayId)
        return reply.forbidden("Use the TV enrolled in this room.");
    }
    const code = await currentCode(room, options.rotateCodeByRoomNumber);
    return { roomNumber, pairingCode: code.pairingCode, expiresAt: code.pairingCodeUntil };
  });

  app.post("/api/pair", async (req, reply) => {
    reply.header("cache-control", "no-store");
    const parsed = pair.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Enter the room number and four digits shown on the TV.");
    if (failures.blocked(req.ip)) return reply.tooManyRequests("Too many tries. Wait a few minutes and scan the TV code again.");
    const { roomNumber, pairingCode, guestDeviceId } = parsed.data;
    // First, because it can end the last event in the room and its code.
    const gate = await options.gate?.(roomNumber);
    // Codes repeat across a large property. Never select a room by code alone.
    const room = await db.room.findFirst({
      where: { roomNumber, pairingCode, isActive: true, pairingCodeUntil: { gt: new Date() } },
      select: { id: true, meeting: true, chromecastIp: true, stayId: true, pairingCodeUntil: true, tvs: pendingScreens },
    });
    if (!room) {
      failures.fail(req.ip);
      if (failures.blocked(req.ip)) options.tell?.(req.ip, "codes");
      return reply.unauthorized("Check the room number and scan the latest code on the TV.");
    }
    if (gate && !gate.open) return reply.conflict(gate.message);
    if (room.tvs.length) return reply.conflict(turnoverMessage);
    const binding = app.isolation ? await app.isolation.binding(req.ip, roomNumber, room.meeting) : {};
    if (!binding || (app.isolation && !await app.isolation.unique(roomNumber, room.chromecastIp)))
      return reply.forbidden("Confirm your room and sign in to the hotel Wi-Fi.");
    const guestSessionId = nanoid(16);
    const expiresAt = new Date(Date.now() + options.sessionTtlMinutes * 60_000);
    // In a meeting room the session follows the event, which can still run late. The phone's own token has the usual limit.
    await db.castSession.create({ data: { ...binding, receiver: room.chromecastIp, guestDeviceId, guestSessionId, roomId: room.id, stayId: room.stayId, expiresAt: gate ? gate.until : expiresAt } });
    app.experience?.begin("cast",guestSessionId,undefined,roomNumber,undefined,room.stayId);
    try {
      // The proxy registration is a stateless readiness check. The two
      // attempts share one deadline and the same session and stay checks.
      const signal = AbortSignal.timeout(5000);
      const register = async () => {
        const res = await fetch(options.castingProxyUrl + "/api/proxy/register", {
          method: "POST", redirect: "error", signal,
          headers: { "Content-Type": "application/json", "x-proxy-secret": options.proxySharedSecret },
          body: JSON.stringify({ guestSessionId, roomNumber, chromecastIp: room.chromecastIp }),
        });
        await res.body?.cancel();
        return res.status;
      };
      const status = await register().catch(error => {
        if (error instanceof TypeError && !signal.aborted) return 502;
        throw error;
      });
      if (status < 200 || status >= 300) {
        const retried = [502,503,504].includes(status) && !signal.aborted &&
          await app.experience?.retry("cast", async () => {
            const next = await register();
            return next >= 200 && next < 300;
          });
        if (!retried) throw Error("Registration rejected");
        app.experience?.markRetried("cast",guestSessionId);
      }
      // A checkout, reset or receiver change may have completed during registration.
      const active = await db.castSession.findFirst({
        where: { guestSessionId, status: "ACTIVE", expiresAt: { gt: new Date() },
          room: { isActive: true, tvs: { none: pendingScreen }, roomNumber, stayId: room.stayId, pairingCode, pairingCodeUntil: { equals: room.pairingCodeUntil, gt: new Date() }, chromecastIp: room.chromecastIp } },
        select: { id: true },
      });
      if (!active || (app.isolation && (
          !await app.isolation.unique(roomNumber, room.chromecastIp) ||
          !await app.isolation.binding(req.ip, roomNumber, room.meeting, binding.wifiSessionId ?? null)))) {
        app.experience?.cancel("cast",guestSessionId);
        throw Error("Room changed");
      }
    } catch {
      app.experience?.finish("cast",guestSessionId,false);
      await db.castSession.updateMany({ where: { guestSessionId, status: "ACTIVE" },
        data: { status: "TERMINATED", endedAt: new Date() } });
      req.log.warn("Cast registration unavailable or room changed");
      return reply.serviceUnavailable("Could not confirm your room TV. Scan the latest TV code and try again.");
    }
    const proxyToken = app.jwt.sign({
      sid: guestSessionId, gdid: guestDeviceId, roomNumber, scope: "cast:proxy", stay: room.stayId, receiver: room.chromecastIp,
      receipt: parsed.data.discoveryReceipt,
    } satisfies GuestProxyJwtPayload, { expiresIn: options.sessionTtlMinutes * 60 });
    app.experience?.begin("launch",guestSessionId,undefined,roomNumber,undefined,room.stayId);
    return reply.code(201).send({ message: "Pairing successful", guestSessionId, guestDeviceId,
      proxyToken, roomNumber, discoveryReceipt: parsed.data.discoveryReceipt, recovery: app.experience?.canRetry("cast"), chromecastIp: room.chromecastIp, expiresAt, websiteUrl: await hotelWebsite(db) });
  });
}
