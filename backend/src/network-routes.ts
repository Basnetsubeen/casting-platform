import type { FastifyInstance } from "fastify";
import { requirePermission } from "./auth.js";
import { fetchPorts, putPort } from "./network-config-client.js";

export function registerNetworkRoutes(app: FastifyInstance, networkConfigSocketPath: string) {
  app.get("/api/network/ports", { preHandler: requirePermission("network.manage") }, async (req, reply) => {
    try {
      const { status, body } = await fetchPorts(networkConfigSocketPath);
      return reply.code(status).send(body);
    } catch (error) {
      req.log.error({ error }, "network-config-service unreachable");
      return reply.badGateway("Network configuration service unavailable");
    }
  });

  app.put(
    "/api/network/ports/:portId",
    { preHandler: requirePermission("network.manage") },
    async (req, reply) => {
      const portId = (req.params as { portId: string }).portId;
      try {
        const { status, body } = await putPort(networkConfigSocketPath, portId, req.body);
        return reply.code(status).send(body);
      } catch (error) {
        req.log.error({ error }, "network-config-service unreachable");
        return reply.badGateway("Network configuration service unavailable");
      }
    },
  );
}
