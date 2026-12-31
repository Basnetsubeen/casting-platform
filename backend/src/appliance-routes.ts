import type { FastifyInstance } from "fastify";
import { requirePermission } from "./auth.js";
import { hostService, type HostTarget } from "./host-service.js";

/** Staff view of the appliance itself. The factory network reset stays on the console port, for someone standing at the device. */
export function registerApplianceRoutes(app: FastifyInstance, target: HostTarget) {
  const { call, answer } = hostService(app, target, "The device status service isn’t running.");
  app.get("/api/appliance", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, async () => {
    const [status, history] = await Promise.all([call("/status"), call("/history")]);
    return { status: 200, body: { status: status.body, history: history.body } };
  }));
  app.post("/api/appliance/locate", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/locate", "POST", req.body ?? {})));
  app.post("/api/appliance/test", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/test", "POST", {})));
  // Only an update that is ready can restart the device from here. The service on the device decides.
  app.post("/api/appliance/update", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/update/restart", "POST", {})));
  // For the command line in the console. The device decides what it shows and what may restart.
  app.get("/api/appliance/services", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/services")));
  app.get("/api/appliance/processes", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/processes")));
  app.get("/api/appliance/logs", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/logs?" + new URLSearchParams(req.query as Record<string, string>))));
  app.post("/api/appliance/services/:id/restart", { preHandler: requirePermission("network.manage") }, (req, reply) => {
    if (req.account?.role !== "ADMINISTRATOR") return reply.forbidden("Only property administrators can restart services.");
    return answer(req, reply, () => call(`/services/${encodeURIComponent((req.params as { id: string }).id)}/restart`, "POST", {}));
  });
  app.post("/api/appliance/restart", { preHandler: requirePermission("network.manage") }, (req, reply) => {
    if (req.account?.role !== "ADMINISTRATOR") return reply.forbidden("Only property administrators can restart the device.");
    return answer(req, reply, () => call("/restart", "POST", { from: "staff console" }));
  });
  app.put("/api/appliance/pin", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/pin", "PUT", req.body ?? {})));
}
