import type { PrismaClient } from "@prisma/client";
import { occupied } from "./occupied.js";
import { wakeState } from "./wake.js";

const EARLY = 30_000, TRIES = 3;

/** Switches a room's TVs on just before its alarm rings, so the alarm is seen and heard. Run it every ten seconds. */
export function alarmTvs(db: Pick<PrismaClient, "wakeUpCall">, wake: (room: string) => Promise<unknown>, warn: (message: string) => void, clock = Date.now) {
  const tried = new Map<string, number>(); // times tried for one ring of one room. TRIES means done.
  return async () => {
    const soon = clock() + EARLY, ringing = [];
    for (const c of await db.wakeUpCall.findMany({ where: { answeredAt: null }, include: { room: true } })) {
      const key = c.roomId + +(c.snoozedUntil ?? c.at);
      if (occupied(c.room) && wakeState(c, new Date(soon)) === "ringing") ringing.push({ key, room: c.room.roomNumber });
    }
    for (const key of tried.keys()) if (!ringing.some((r) => r.key === key)) tried.delete(key);
    await Promise.all(ringing.filter((r) => (tried.get(r.key) ?? 0) < TRIES).map(async ({ key, room }) => {
      const n = (tried.get(key) ?? 0) + 1; tried.set(key, n);
      await wake(room).then(() => tried.set(key, TRIES), (e: Error) => { if (n === TRIES) warn(`The alarm of room ${room} could not switch the TV on: ${e.message}`); });
    }));
  };
}
