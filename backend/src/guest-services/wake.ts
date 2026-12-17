import type { Prisma, WakeUpCall } from "@prisma/client";

const RING_MS = 5 * 60_000;
const SNOOZE_MS = 10 * 60_000;

export type WakeState = "none" | "upcoming" | "ringing" | "answered" | "missed";

/** Ringing from `snoozedUntil ?? at` until answered; missed when still unanswered 5 minutes after it rang. */
export function wakeState(call: Pick<WakeUpCall, "at" | "snoozedUntil" | "answeredAt"> | null, now: Date): WakeState {
  if (!call) return "none";
  if (call.answeredAt) return "answered";
  const rang = now.getTime() - (call.snoozedUntil ?? call.at).getTime();
  return rang < 0 ? "upcoming" : rang < RING_MS ? "ringing" : "missed";
}

export const validWakeTime = (at: Date, now: Date) => at.getTime() > now.getTime() && at.getTime() <= now.getTime() + 26 * 3600_000;

/** Sets or clears the room's call. Clearing a ringing or missed call marks it answered so it isn't silently lost. */
export async function setWake(tx: Prisma.TransactionClient, roomId: string, at: Date | null, setBy: "tv" | "ipad" | "staff", now: Date) {
  if (at) {
    await tx.wakeUpCall.upsert({ where: { roomId }, create: { roomId, at, setBy },
      update: { at, setBy, snoozedUntil: null, answeredAt: null, handledAt: null } });
    return;
  }
  const state = wakeState(await tx.wakeUpCall.findUnique({ where: { roomId } }), now);
  if (state === "ringing" || state === "missed") await tx.wakeUpCall.update({ where: { roomId }, data: { answeredAt: now } });
  else await tx.wakeUpCall.deleteMany({ where: { roomId } });
}

async function ringing(tx: Prisma.TransactionClient, roomId: string, now: Date) {
  return wakeState(await tx.wakeUpCall.findUnique({ where: { roomId } }), now) === "ringing";
}

/** False when no call is ringing. */
export async function snooze(tx: Prisma.TransactionClient, roomId: string, now: Date) {
  if (!await ringing(tx, roomId, now)) return false;
  await tx.wakeUpCall.update({ where: { roomId }, data: { snoozedUntil: new Date(now.getTime() + SNOOZE_MS) } });
  return true;
}

/** False when no call is ringing. */
export async function answer(tx: Prisma.TransactionClient, roomId: string, now: Date) {
  if (!await ringing(tx, roomId, now)) return false;
  await tx.wakeUpCall.update({ where: { roomId }, data: { answeredAt: now } });
  return true;
}
