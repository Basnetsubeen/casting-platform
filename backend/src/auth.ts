import type { FastifyRequest, FastifyReply } from "fastify";

export type AdminJwtPayload = { sub: string; role: "admin" };

export async function verifyAdmin(req: FastifyRequest, reply: FastifyReply) {
  try {
    await req.jwtVerify<AdminJwtPayload>();
    if ((req.user as AdminJwtPayload | undefined)?.role !== "admin")
      return reply.forbidden("Admin role required");
  } catch {
    return reply.unauthorized("Invalid or missing admin token");
  }
}
