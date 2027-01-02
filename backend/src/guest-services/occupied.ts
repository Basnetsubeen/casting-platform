import type { Prisma, PrismaClient, Room } from "@prisma/client";

/** A guest is checked in: active room with a name or reservation and no past departure. */
export const occupied = (room: Pick<Room, "isActive" | "guestDisplayName" | "reservationId" | "guestDeparture">) =>
  room.isActive && Boolean(room.guestDisplayName?.trim() || room.reservationId)
  && (!room.guestDeparture || room.guestDeparture.getTime() > Date.now());

/** What belongs to this stay, also after the guest moved to another room. */
export const ownedBy = (room: Pick<Room, "stayId" | "reservationId">) => ({ OR: [{ stayId: room.stayId }, ...(room.reservationId ? [{ reservationId: room.reservationId }] : [])] });

/** Finds the room each stay is in now. Nothing for a guest who has left. */
export async function roomsNow(db: PrismaClient | Prisma.TransactionClient, rows: { stayId: string | null; reservationId: string | null }[]) {
  const rooms = (await db.room.findMany({ where: { OR: [{ stayId: { in: rows.flatMap((r) => r.stayId ?? []) } }, { reservationId: { in: rows.flatMap((r) => r.reservationId ?? []) } }] } })).filter(occupied);
  return (r: { stayId: string | null; reservationId: string | null }) => (r.stayId ? rooms.find((x) => x.stayId === r.stayId || (r.reservationId && x.reservationId === r.reservationId)) : undefined);
}
