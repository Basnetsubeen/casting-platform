import sensible from "@fastify/sensible";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { Invalid, NotFound, type Inspector } from "./inspector.js";

const mac = z.string().transform((m) => m.toLowerCase()).refine((m) => /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(m), "Invalid device address");
const isolation = z.strictObject({ ip: z.ipv4().optional(), mac: mac.optional(), minutes: z.number().int().min(5).max(10_080) })
  .refine((b) => b.ip || b.mac, "Choose a device");

/** Control API on the root-only Unix socket; the backend is the only client. */
export function buildApp(inspector: Inspector): FastifyInstance {
  const app = Fastify({ logger: false });
  app.register(sensible);
  app.setErrorHandler((error, _req, reply) =>
    error instanceof NotFound ? reply.notFound(error.message) : error instanceof Invalid ? reply.badRequest(error.message) : reply.send(error));

  // The watchdog restarts this service from /health. The engine's own state is in /status.
  app.get("/health", async () => ({ ok: true }));
  app.get("/status", async () => inspector.status());
  app.get("/events", async () => inspector.events());
  app.put("/policy", async (req) => { await inspector.setPolicy(req.body); return inspector.status(); });
  app.post("/rules/update", async (_req, reply) => { void inspector.updateRules(); return reply.code(202).send({ ok: true }); });
  app.post("/isolate", async (req) => {
    const body = isolation.safeParse(req.body);
    if (!body.success) throw new Invalid(body.error.issues[0].message);
    await inspector.isolate(body.data, body.data.minutes);
    return inspector.status();
  });
  app.delete("/isolate/:mac", async (req) => {
    const parsed = mac.safeParse((req.params as { mac: string }).mac);
    if (!parsed.success) throw new Invalid("Invalid device address");
    await inspector.release(parsed.data);
    return inspector.status();
  });
  return app;
}
