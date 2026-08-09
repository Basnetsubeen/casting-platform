import Fastify, { type FastifyInstance } from "fastify";
import sensible from "@fastify/sensible";

export function buildApp(): FastifyInstance {
  const app = Fastify({ logger: true });
  app.register(sensible);

  app.get("/health", async () => ({ ok: true }));

  return app;
}
