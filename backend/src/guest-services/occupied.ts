import type { Room } from "@prisma/client";

/** A guest is checked in: active room with a name or reservation and no past departure. */
export const occupied = (room: Pick<Room, "isActive" | "guestDisplayName" | "reservationId" | "guestDeparture">) =>
  room.isActive && Boolean(room.guestDisplayName?.trim() || room.reservationId)
  && (!room.guestDeparture || room.guestDeparture.getTime() > Date.now());
