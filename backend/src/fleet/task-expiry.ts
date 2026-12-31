import type { Prisma } from "@prisma/client";
const now = () => new Date();
export async function expire(tx: Prisma.TransactionClient, hotelId: string, revoked = false) {
  return closeTasks(tx, { hotelId, slot: hotelId }, revoked);
}
export async function expireMany(tx: Prisma.TransactionClient, ids: string[]) {
  if (ids.length) await closeTasks(tx, { slot: { in: ids } }, false);
}
async function closeTasks(tx: Prisma.TransactionClient, scope: Prisma.FleetTaskWhereInput, revoked: boolean) {
  const where = { ...scope, ...(!revoked && { expires: { lte: now() } }) };
  for (const state of ["queued", "claimed"])
    await tx.fleetTask.updateMany({
      where: { ...where, state },
      data: {
        state: state === "claimed" ? "unconfirmed" : revoked ? "cancelled" : "expired",
        slot: null,
        finished: now(),
        outcome:
          state === "claimed"
            ? "Result not received. Check the hotel before retrying."
            : revoked
              ? "Reporting key changed."
              : "Not collected before expiry.",
      },
    });
}
