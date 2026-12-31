import type { PrismaClient, RoomTv } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { roomTvFor } from "../guest-services/token.js";
import { fromGuestWifi } from "../guest-network.js";
import { mark } from "../fleet/editions.js";

const receipt = z.strictObject({
  ref: z.string().regex(/^[a-f0-9]{32}$/),
  revision: z.number().int().positive(),
  landingId: z.guid().nullable(),
});

export function registerLandingReceipts(app: FastifyInstance, db: PrismaClient) {
  app.post("/api/tv/landing-receipt", { bodyLimit: 1024 }, async (req, reply) => {
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    const input = receipt.safeParse(req.body);
    if (!input.success) return reply.badRequest("Invalid landing revision.");
    const binding = await roomTvFor(db, req);
    if (!binding) return reply.unauthorized("Enrol this TV first.");
    const { room, tv } = binding;
    const { revision, ref, landingId } = input.data;
    if (mark({ ...room, publication: null }).ref !== ref) return reply.forbidden("Room mismatch.");
    // A stale client cannot acknowledge another screen, a newer rollout or an intervening rollback.
    const saved = await db.roomTv.updateMany({
      where: {
        id: tv.id, roomId: room.id, tokenHash: tv.tokenHash, resetId: null,
        room: { isActive: true, publication: { revision, landingId } },
      },
      data: { landingRevision: revision, landingRoomId: room.id, landingSeenAt: new Date() },
    });
    if (!saved.count) return reply.conflict("Refresh the TV home page.");
    return reply.code(204).send();
  });
}

type Screen = Pick<RoomTv, "lastSeen" | "resetId" | "pairedAt" | "landingRevision" | "landingRoomId" | "landingSeenAt">;
export function displayReport(rooms: (Parameters<typeof mark>[0] & { isActive: boolean; tvs: Screen[] })[], now: number) {
  return rooms.flatMap(room => {
    if (!room.isActive || !room.publication) return [];
    const { ref, revision } = mark(room);
    let confirmed = 0, offline = 0, resetting = 0;
    for (const tv of room.tvs) {
      if (tv.resetId) resetting++;
      else if (!tv.lastSeen || now - tv.lastSeen.getTime() > 180000 || tv.lastSeen.getTime() > now + 10000) offline++;
      else if (tv.landingRoomId === room.id && tv.landingRevision === revision && tv.landingSeenAt &&
        tv.pairedAt && tv.landingSeenAt >= tv.pairedAt) confirmed++;
    }
    return [{ ref, revision, total: room.tvs.length, confirmed, offline, resetting }];
  });
}
