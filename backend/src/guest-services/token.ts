import { createHash } from "node:crypto";
import type { PrismaClient, Room, RoomTv } from "@prisma/client";
import type { FastifyRequest } from "fastify";

export const hashToken = (secret: string) => createHash("sha256").update(secret).digest("hex");

/** The room TV behind the X-Room-Tv header, or null when missing, unknown, deleted or in an inactive room. */
export async function roomTvFor(db: PrismaClient, req: FastifyRequest): Promise<{ tv: RoomTv; room: Room } | null> {
  const secret = req.headers["x-room-tv"];
  if (typeof secret !== "string" || !/^[0-9a-f]{64}$/.test(secret)) return null;
  const found = await db.roomTv.findUnique({ where: { tokenHash: hashToken(secret) }, include: { room: true } });
  if (!found?.room.isActive) return null;
  const { room, ...tv } = found;
  if (!tv.lastSeen || Date.now() - tv.lastSeen.getTime() > 60_000) {
    await db.roomTv.updateMany({ where: { id: tv.id }, data: { lastSeen: new Date() } });
  }
  return { tv, room };
}
