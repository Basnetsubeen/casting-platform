import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { logQuery, type Inside } from "./inside.js";
import { Refused, type Monitor } from "./monitor.js";

export const locateBody = z.strictObject({ minutes: z.number().int().min(0).max(30), portId: z.string().regex(/^port[1-6]$/).optional() });
const pin = z.string().regex(/^\d{6,12}$/, "Use 6 to 12 digits.");

/** Control API on the root-only Unix socket. Its clients are the backend and the console port menu. */
export function buildApp(monitor: Monitor, update?: (method: "GET" | "POST", path: string, body?: unknown) => Promise<{ status: number; body: unknown }>, inside?: Inside): FastifyInstance {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof Refused) return reply.code(409).send({ message: error.message });
    if (error instanceof z.ZodError) return reply.code(400).send({ message: error.issues[0].message });
    return reply.send(error);
  });
  app.get("/health", async () => ({ ok: true }));
  app.get("/status", async () => monitor.status());
  app.get("/history", async () => monitor.history());
  app.post("/test", async () => monitor.test());
  app.post("/locate", async (req) => { const b = locateBody.parse(req.body); await monitor.locate(b.minutes, b.portId); return monitor.status(); });
  app.put("/pin", async (req) => { await monitor.setPin(z.strictObject({ pin: pin.nullable() }).parse(req.body).pin); return { ok: true }; });
  app.post("/network/reset", async (req) => monitor.resetNetwork(z.strictObject({ pin }).parse(req.body).pin));
  app.post("/network/settle", async (req) => {
    const b = z.strictObject({ pin, id: z.string().max(64), keep: z.boolean() }).parse(req.body);
    await monitor.settleNetwork(b.pin, b.id, b.keep);
    return { ok: true };
  });
  app.post("/restart", async (req) => {
    await monitor.restart(z.strictObject({ from: z.literal("staff console").optional() }).parse(req.body ?? {}).from);
    return { ok: true };
  });
  if (inside) {
    app.get("/services", async () => inside.services());
    app.get("/processes", async () => inside.processes());
    app.get("/logs", async (req) => ({ lines: await inside.logs(logQuery.parse(req.query)) }));
    app.post("/services/:id/restart", async (req) => { await inside.restart((req.params as { id: string }).id); return { ok: true }; });
  }
  // hotel-update runs beside this service, because it needs the system partition and this one doesn't.
  for (const [method, url, path] of [["GET", "/update", "/status"], ["POST", "/update", "/offer"], ["POST", "/update/restart", "/restart"]] as const)
    app.route({ method, url, handler: async (req, reply) => {
      const answer = await update?.(method, path, method === "POST" ? req.body ?? {} : undefined).catch(() => null);
      return answer ? reply.code(answer.status).send(answer.body) : reply.code(503).send({ message: "The update service doesn’t answer." });
    } });
  return app;
}
