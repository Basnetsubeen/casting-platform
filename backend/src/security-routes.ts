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
  app.get("/api/security/approvals", { preHandler: requirePermission("network.manage") }, (req, reply) =>
    answer(req, reply, () => call("/approvals?" + new URLSearchParams(req.query as Record<string, string>))));
  app.delete("/api/security/approvals/:id", { preHandler: requirePermission("network.manage") }, (req, reply) =>
    answer(req, reply, () => call("/approvals/" + encodeURIComponent((req.params as {id:string}).id) + "/revoke", "POST", { by:req.account!.username })));
  app.get("/api/security/traffic", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/traffic")));
  app.get("/api/security/signatures", { preHandler: requirePermission("network.manage") }, (req, reply) =>
    answer(req, reply, () => call("/signatures?" + new URLSearchParams(req.query as Record<string, string>))));
  app.get("/api/security/incidents", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/incidents")));
  app.put("/api/security/incidents/:id", { preHandler: requirePermission("network.manage") }, (req, reply) =>
    answer(req, reply, () => call("/incidents/" + encodeURIComponent((req.params as { id: string }).id), "PUT", { ...(req.body as object ?? {}), by: req.account!.username })));
  app.get("/api/security/programs", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/programs")));
  app.put("/api/security/programs/:sha256", { preHandler: requirePermission("network.manage") }, (req, reply) =>
    answer(req, reply, () => call("/programs/" + encodeURIComponent((req.params as { sha256: string }).sha256), "PUT", { ...(req.body as object ?? {}), by: req.account!.username })));
  app.delete("/api/security/held/:name", { preHandler: requirePermission("network.manage") }, (req, reply) =>
    answer(req, reply, () => call("/held/" + encodeURIComponent((req.params as { name: string }).name), "DELETE")));
  app.delete("/api/security/banned/:ip", { preHandler: requirePermission("network.manage") }, (req, reply) =>
    answer(req, reply, () => call("/banned/" + encodeURIComponent((req.params as { ip: string }).ip), "DELETE")));
  app.get("/api/security/habits", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/habits")));
  app.delete("/api/security/habits/:mac", { preHandler: requirePermission("network.manage") }, (req, reply) =>
    answer(req, reply, () => call("/habits/" + encodeURIComponent((req.params as { mac: string }).mac), "DELETE")));
  // The public half only, for devices to trust. The key never leaves the security service.
  app.get("/api/security/certificate", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/certificate")));
  app.post("/api/security/certificate", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/certificate", "POST")));
  // A request for the hotel's own certificate server, and what it signed. Neither holds a key.
  app.post("/api/security/certificate/request", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/certificate/request", "POST")));
  app.put("/api/security/certificate", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/certificate", "PUT", req.body ?? {})));
  app.post("/api/security/rules/update", { preHandler: requirePermission("network.manage") }, (req, reply) =>
    answer(req, reply, () => call("/rules/update", "POST")));
  app.post("/api/security/isolate", { preHandler: requirePermission("network.manage") }, (req, reply) =>
    answer(req, reply, () => call("/isolate", "POST", req.body ?? {})));
  app.delete("/api/security/isolate/:mac", { preHandler: requirePermission("network.manage") }, (req, reply) =>
    answer(req, reply, () => call("/isolate/" + encodeURIComponent((req.params as { mac: string }).mac), "DELETE")));
}
