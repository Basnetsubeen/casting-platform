import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

// Editors supply the original updatedAt value. Keep the check inside the
// mutation, including for deletion, so two operators cannot both win.
// Legacy integrations without a revision still use the original API.
export async function changeContent<T>(
  req: FastifyRequest, reply: FastifyReply,
  write: (match: {updatedAt?: Date}) => Promise<T>,
) {
  const revision = z.object({ revision:z.iso.datetime().optional() }).safeParse(req.query);
  if (!revision.success) return reply.badRequest("Reload the record to get its current revision.");
  try {
    return await write(revision.data.revision ? {updatedAt:new Date(revision.data.revision)} : {});
  } catch (error) {
    switch ((error as {code?:string}).code) {
      case "P2025":
        return reply.conflict("This record changed or was deleted. Refresh and reopen it before saving.");
      case "P2002":
        return reply.conflict("That address is already in use. Choose a different short name.");
      case "P2003":
        return reply.conflict("A linked record changed. Refresh and check the references.");
      default:
        throw error;
    }
  }
}
