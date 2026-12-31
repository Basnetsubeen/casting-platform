import type { FastifyInstance } from "fastify";
import { requirePermission } from "./auth.js";
import { followNetworks } from "./portal-networks.js";
import { fetchPorts, putPort, gatewayRequest } from "./network-config-client.js";

/** A command for the gateway, or its state. The sign-in pages follow every change. */
export async function gatewayOrder(app: FastifyInstance, socketPath: string, command?: object) {
  const answer = await gatewayRequest(socketPath, command);
  if (answer.status === 200) await followNetworks(app, answer.body).catch((error) => app.log.error({ error }, "Sign-in pages could not follow the network change"));
  return answer;
}

export function registerNetworkRoutes(app: FastifyInstance, networkConfigSocketPath: string) {
  const order = (command?: object) => gatewayOrder(app, networkConfigSocketPath, command);
  app.route({
    method: ["GET", "POST"],
    url: "/api/network/gateway",
    preHandler: requirePermission("network.manage"),
    handler: async (req, reply) => {
      try {
        const command =
          req.method === "POST" ? { ...(req.body as object), actor: req.account!.username } : undefined;
        const { status, body } = await order(command);
        return reply.header("Cache-Control", "no-store").code(status).send(body);
      } catch (error) {
        req.log.error({ error }, "Gateway service unavailable");
        return reply.badGateway("Gateway service unavailable. Reconnect before editing.");
      }
    },
  });
  // Checks that run on the gateway and change nothing. Only the named fields are passed on.
  const tools = { reach: ["target"], lookup: ["name"], capture: ["portId", "seconds", "address"], "vpn-key": [], "tunnel-key": ["secret"], "routing-key": ["secret"], "live-routing-key": [], "routing-preview": ["profile", "scenario"], "line-key": ["secret"], versions: null, version: ["id"], tables: null, leases: null, live: null, multicast: null };
  for (const [tool, fields] of Object.entries(tools))
    app.route({
      method: fields ? "POST" : "GET",
      url: "/api/network/gateway/" + tool,
      preHandler: requirePermission("network.manage"),
      handler: async (req, reply) => {
        try {
          const sent = (req.body ?? {}) as Record<string, unknown>;
          const command = fields ? Object.fromEntries(fields.map((f) => [f, sent[f]])) : undefined;
          const { status, body } = await gatewayRequest(networkConfigSocketPath, command, "/" + tool);
          return reply.header("Cache-Control", "no-store").code(status).send(body);
        } catch (error) {
          req.log.error({ error }, "Gateway service unavailable");
          return reply.badGateway("Gateway service unavailable.");
        }
      },
    });
  // An internet line's history and speed test, the spare device and the pretend guest. The gateway checks what was sent.
  for (const page of ["/lines", "/pair", "/guest-check"]) app.route({
    method: ["GET", "POST"],
    url: "/api/network/gateway" + page,
    preHandler: requirePermission("network.manage"),
    handler: async (req, reply) => {
      try {
        const { status, body } = await gatewayRequest(networkConfigSocketPath, req.method === "POST" ? (req.body ?? {}) : undefined, page);
        return reply.header("Cache-Control", "no-store").code(status).send(body);
      } catch (error) {
        req.log.error({ error }, "Gateway service unavailable");
        return reply.badGateway("Gateway service unavailable.");
      }
    },
  });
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
