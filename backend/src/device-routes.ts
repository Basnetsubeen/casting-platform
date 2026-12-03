import type { FastifyInstance } from "fastify";
import { Agent, fetch } from "undici";
import { requirePermission } from "./auth.js";
import { dmPermission } from "./permissions.js";

export interface DeviceManagerTarget {
  /** Unix socket of the host-native device-manager (appliance). */
  socketPath: string;
  /** Optional TCP base URL, used in development where a host socket can't be bind-mounted. */
  url?: string;
}

/**
 * Admin-only pass-through to device-manager: `/api/dm/<path>` → `<path>` on the service.
 * The service owns validation; this layer adds authentication and records which user acted.
 */
export function registerDeviceRoutes(app: FastifyInstance, target: DeviceManagerTarget) {
  const base = target.url?.replace(/\/$/, "") || "http://localhost";
  let agent: Agent | null = null;
  app.addHook("onClose", async () => {
    await agent?.close();
  });
  const dispatcher = () => {
    if (target.url) return undefined;
    agent ??= new Agent({ connect: { socketPath: target.socketPath } });
    return agent;
  };

  app.route({
    method: ["GET", "POST", "PATCH", "DELETE"],
    url: "/api/dm/*",
    preHandler: requirePermission((req) => dmPermission(req.method, (req.params as { "*": string })["*"])),
    handler: async (req, reply) => {
      const rest = (req.params as { "*": string })["*"];
      const query = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";

      const hasBody = req.method !== "GET" && req.method !== "DELETE" && req.body !== undefined;
      try {
        const res = await fetch(`${base}/${rest}${query}`, {
          method: req.method,
          headers: {
            "x-actor": `console:${req.account!.username}`,
            ...(hasBody ? { "content-type": "application/json" } : {}),
          },
          body: hasBody ? JSON.stringify(req.body) : undefined,
          dispatcher: dispatcher(),
          signal: AbortSignal.timeout(60_000),
        });
        const raw = await res.text();
        reply.code(res.status);
        if (!raw) return reply.send();
        try {
          return reply.send(JSON.parse(raw));
        } catch {
          return reply.type("text/plain").send(raw);
        }
      } catch (error) {
        req.log.error({ error }, "device-manager unreachable");
        return reply.badGateway("Device manager service unavailable");
      }
    },
  });
}
