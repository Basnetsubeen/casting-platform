import type { Prisma, PrismaClient, Room } from "@prisma/client";
import { z } from "zod";
import { bookCommand, bookFor, cancelBooking, takeBookingBack } from "./bookings.js";
import { occupied } from "./occupied.js";
import { cancelOrder, orderCommand, placeOrder, takeBack, type Money } from "./orders.js";

const id = z.string().min(1).max(80);
/** What a guest can do from the room TV and from their own phone alike. */
export const guestCommands = [
  orderCommand,
  cancelOrder, bookCommand, cancelBooking,
  z.object({ type: z.literal("request"), optionId: id }).strict(),
  // Control and text-direction characters could disguise a message on the staff's screen.
  z.object({ type: z.literal("write"), text: z.string().max(600).transform((s) => s.replace(/[\p{Cc}\p{Cf}]/gu, "").trim()).pipe(z.string().min(1).max(300)) }).strict(),
  z.object({ type: z.literal("cancel"), id }).strict(),
] as const;
export const guestCommand = z.discriminatedUnion("type", [...guestCommands]);

/** Without the guest's words: this title is what alerts and the event list show. */
const WRITTEN = "Message from the guest";
export type Refusal = { status: 400 | 403 | 409 | 429; message: string };
const refuse = (status: Refusal["status"], message: string): Refusal => ({ status, message });

/** Serializes with checkout (which rotates stayId) and with the room's other screens. */
export async function lockStay(tx: Prisma.TransactionClient, roomId: string, stay: string): Promise<Room | Refusal> {
  const rows = await tx.$queryRaw<{ id: string; stayId: string }[]>`SELECT r.id, r."stayId" FROM "Room" r WHERE r.id = ${roomId} FOR UPDATE`;
  if (rows[0]?.stayId !== stay) return refuse(403, "This stay has ended.");
  const room = await tx.room.findUniqueOrThrow({ where: { id: roomId } });
  return occupied(room) ? room : refuse(403, "Guest services open when you check in.");
}

/** Returns what to tell the guest when it can't be done. The caller holds the room's lock. */
export async function runGuestCommand(tx: Prisma.TransactionClient, room: Room, source: "tv" | "phone", command: z.infer<typeof guestCommand>, cash: Money | null, now: Date): Promise<Refusal | null> {
  const roomId = room.id;
  const full = async () => await tx.roomRequest.count({ where: { roomId, doneAt: null } }) >= 10;
  switch (command.type) {
    case "request": {
      const option = await tx.requestOption.findFirst({ where: { id: command.optionId, isActive: true } });
      if (!option) return refuse(400, "Request unavailable.");
      const recent = await tx.roomRequest.findFirst({ where: { roomId, source, createdAt: { gt: new Date(now.getTime() - 10_000) } },
        orderBy: { createdAt: "desc" } });
      if (recent) return refuse(429, "Please wait before trying again.");
      if (await full()) return refuse(409, "Too many open requests.");
      await tx.roomRequest.createMany({ data: [{ roomId, title: option.title, source }], skipDuplicates: true });
      return null;
    }
    case "write": {
      const open = await tx.roomRequest.findFirst({ where: { roomId, title: WRITTEN, doneAt: null } });
      if (!open) {
        if (await full()) return refuse(409, "Too many open requests.");
        await tx.roomRequest.createMany({ data: [{ roomId, title: WRITTEN, note: command.text, source }], skipDuplicates: true });
        return null;
      }
      const note = open.note + "\n" + command.text;
      if (note.length > 1000) return refuse(409, "Too many open requests.");
      await tx.roomRequest.update({ where: { id: open.id }, data: { note } });
      return null;
    }
    case "cancel":
      return (await tx.roomRequest.deleteMany({ where: { roomId, id: command.id, doneAt: null } })).count ? null : refuse(409, "This request is no longer pending.");
    case "order": {
      const refused = await placeOrder(tx, room, source, command, cash!, now);
      return refused ? refuse(409, refused) : null;
    }
    case "book": {
      const refused = await bookFor(tx, room, source, command, now);
      return refused ? refuse(409, refused) : null;
    }
    case "cancel-booking":
      return await takeBookingBack(tx, room, command.id, now) ? null : refuse(409, "This booking can't be cancelled here. Please call the front desk.");
    case "cancel-order":
      return await takeBack(tx, room, command.id, now) ? null : refuse(409, "The kitchen has started this order. Please call the front desk.");
  }
}

/** What the guest can ask for, and what the room asked for since yesterday. */
export const roomRequests = (db: PrismaClient, roomId: string, now: Date) => Promise.all([
  db.requestOption.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { title: "asc" }], select: { id: true, title: true } }),
  db.roomRequest.findMany({ where: { roomId, createdAt: { gte: new Date(now.getTime() - 86_400_000) } },
    orderBy: { createdAt: "desc" }, take: 30, select: { id: true, title: true, note: true, createdAt: true, doneAt: true, source: true } }),
]);
