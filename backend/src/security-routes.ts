import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Agent, fetch } from "undici";
import { requirePermission } from "./auth.js";

/** Staff access to security-service, which owns validation. The socket is root-only, so this is the only way in. */
export function registerSecurityRoutes(app: FastifyInstance, target: { socketPath: string; url?: string }) {
  const agent = target.url ? undefined : new Agent({ connect: { socketPath: target.socketPath } });
  app.addHook("onClose", async () => { await agent?.close(); });
  const call = async (path: string, method = "GET", body?: unknown) => {
    const res = await fetch((target.url?.replace(/\/$/, "") || "http://localhost") + path, {
      method, dispatcher: agent, signal: AbortSignal.timeout(15_000),
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() };
  };
  const answer = async (req: FastifyRequest, reply: FastifyReply, work: () => Promise<{ status: number; body: unknown }>) => {
    try {
      const { status, body } = await work();
      return reply.header("Cache-Control", "no-store").code(status).send(body);
    } catch (error) {
      req.log.error({ error }, "security-service unreachable");
      return reply.badGateway("The security service isn't running.");
    }
  };
  app.get("/api/security", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, async () => {
    const [status, events] = await Promise.all([call("/status"), call("/events")]);
    return { status: 200, body: { status: status.body, events: events.body } };
  }));
  app.put("/api/security/policy", { preHandler: requirePermission("network.manage") }, (req, reply) =>
    answer(req, reply, () => call("/policy", "PUT", req.body ?? {})));
  app.post("/api/security/rules/update", { preHandler: requirePermission("network.manage") }, (req, reply) =>
    answer(req, reply, () => call("/rules/update", "POST")));
  app.post("/api/security/isolate", { preHandler: requirePermission("network.manage") }, (req, reply) =>
    answer(req, reply, () => call("/isolate", "POST", req.body ?? {})));
  app.delete("/api/security/isolate/:mac", { preHandler: requirePermission("network.manage") }, (req, reply) =>
    answer(req, reply, () => call("/isolate/" + encodeURIComponent((req.params as { mac: string }).mac), "DELETE")));
}
