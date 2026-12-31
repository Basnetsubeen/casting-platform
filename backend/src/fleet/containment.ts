import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import type { Security } from "../alerts/security.js";
import { hotelId } from "./access.js";

// Return the fields for the existing report write. The caller holds this hotel's
// row lock, so a competing report, release or grant cannot interleave.
export async function contain(
  tx: Prisma.TransactionClient, id: string, sample: Security, received: Date,
  previous: { supportHeldAt: Date | null; supportEvidenceAt: Date | null },
) {
  if (previous.supportEvidenceAt && +previous.supportEvidenceAt >= sample.at) return {};
  const supportEvidenceAt = new Date(sample.at);
  // Failed sign-ins alone must never let a stranger disable remote support.
  const reason = sample.suspicious ? "Suspicious process" :
    sample.firewall === "changed" ? "Default firewall protection missing" : null;
  if (!reason || previous.supportHeldAt) return { supportEvidenceAt };
  await revokeSupport(tx,id,received,reason,"system",sample.at);
  return { supportEvidenceAt, supportHeldAt: received, supportHoldReason: reason,
    accessRevision: { increment: 1 } };
}

export async function holdSupport(tx: Prisma.TransactionClient,id:string,received:Date,reason:string,actor:string) {
  await revokeSupport(tx,id,received,reason,actor);
  await tx.fleetHotel.update({where:{id},data:{supportHeldAt:received,supportHoldReason:reason,accessRevision:{increment:1}}});
}

async function revokeSupport(tx:Prisma.TransactionClient,id:string,received:Date,reason:string,actor:string,observed=+received) {
  const cancelled = await tx.fleetTask.updateMany({
    where: { hotelId: id, slot: id, state: "queued" },
    data: { slot: null, state: "cancelled", outcome: "Remote support suspended by security policy.", finished: received },
  });
  const ended = await tx.supportPeer.updateMany({
    where: { hotelId: id, engineer: { not: null }, revoked: false }, data: { revoked: true },
  });
  await tx.auditEvent.create({ data: { username: actor, method: "CONTAIN",
    route: "/fleet/security/hold", status: 200,
    target: JSON.stringify({ site: id, reason, cancelled: cancelled.count, ended: ended.count, observed }) } });
}

type Check = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
export function registerRelease(app: FastifyInstance, db: PrismaClient, admin: Check) {
  app.post("/api/fleet/hotels/:id/security/release", { preHandler: admin }, async (req, reply) => {
    const id = (req.params as {id: string}).id;
    const body = z.strictObject({ heldAt: z.string().datetime(), ticket: z.string().trim().regex(/^[A-Za-z0-9_-]{4,64}$/) }).safeParse(req.body);
    if (!hotelId.safeParse(id).success || !body.success) return reply.badRequest("Enter the incident ticket ID.");
    const released = await db.$transaction(async tx => {
      const now = Date.now();
      // Match the latest accepted live observation as well as this exact hold.
      const changed = await tx.$executeRaw`UPDATE "FleetHotel" SET "supportHeldAt" = NULL,
          "supportHoldReason" = NULL, "accessRevision" = "accessRevision"+1
        WHERE id=${id} AND "keyHash" IS NOT NULL AND "supportHeldAt"=${new Date(body.data.heldAt)}
          AND "supportEvidenceAt" > "supportHeldAt" AND "supportEvidenceAt" >= ${new Date(now - 90000)}
          AND "supportEvidenceAt" <= ${new Date(now + 10000)}
          AND NOT "healthSimulated" AND "healthReport"->>'supportVerified' = 'true' AND ("healthReport"->'security'->>'at')::bigint =
            (extract(epoch from "supportEvidenceAt") * 1000)::bigint
          AND "healthReport"->'security' @> '{"firewall":"drop","suspicious":0,"changed":0}'::jsonb`;
      if (!changed) return false;
      await tx.auditEvent.create({ data: { username: req.account!.username, method: "RELEASE",
        route: "/fleet/security/release", status: 200, target: JSON.stringify({ site: id, ...body.data }) } });
      return true;
    });
    return released ? { released: true } : reply.conflict("Refresh and wait for a new live report with normal firewall, file and process checks.");
  });
}
