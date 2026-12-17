import { Prisma } from "@prisma/client";
import type { FastifyInstance } from "fastify";

/** Turns "record not found" from the database (e.g. editing an item deleted in another tab) into a 404 instead of a 500. */
export function registerErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      return reply.notFound("This item no longer exists. Reload to see the latest.");
    }
    return reply.send(error);
  });
}
