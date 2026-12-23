import type { FastifyInstance } from "fastify";
import { requirePermission } from "./auth.js";
import { hostService, type HostTarget } from "./host-service.js";

/** Staff access to security-service, which owns validation. The socket is root-only, so this is the only way in. */
export function registerSecurityRoutes(app: FastifyInstance, target: HostTarget) {
  const { call, answer } = hostService(app, target, "The security service isn't running.");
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
