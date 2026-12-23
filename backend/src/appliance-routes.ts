import type { FastifyInstance } from "fastify";
import { requirePermission } from "./auth.js";
import { hostService, type HostTarget } from "./host-service.js";

/** Staff view of the appliance itself. Restart and the factory network reset stay on the console port, for someone standing at the device. */
export function registerApplianceRoutes(app: FastifyInstance, target: HostTarget) {
  const { call, answer } = hostService(app, target, "The device status service isn’t running.");
  app.get("/api/appliance", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, async () => {
    const [status, history] = await Promise.all([call("/status"), call("/history")]);
    return { status: 200, body: { status: status.body, history: history.body } };
  }));
  app.post("/api/appliance/locate", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/locate", "POST", req.body ?? {})));
  app.post("/api/appliance/test", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/test", "POST", {})));
  app.put("/api/appliance/pin", { preHandler: requirePermission("network.manage") }, (req, reply) => answer(req, reply, () => call("/pin", "PUT", req.body ?? {})));
}
