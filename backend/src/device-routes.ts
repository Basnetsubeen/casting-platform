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

export type DeviceManagerCall = (method: string, path: string, body?: unknown, actor?: string) => Promise<{ status: number; body: unknown }>;

/** Calls the device manager over its socket. Throws when it can't be reached. */
export function deviceManager(app: FastifyInstance, target: DeviceManagerTarget): DeviceManagerCall {
  const base = target.url?.replace(/\/$/, "") || "http://localhost";
  let agent: Agent | null = null;
  app.addHook("onClose", async () => { await agent?.close(); });
  return async (method, path, body, actor = "backend") => {
    if (!target.url) agent ??= new Agent({ connect: { socketPath: target.socketPath } });
    const res = await fetch(`${base}/${path}`, {
      method,
      headers: { "x-actor": actor, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      dispatcher: agent ?? undefined,
      signal: AbortSignal.timeout(60_000),
    });
    const raw = await res.text();
    try { return { status: res.status, body: raw ? JSON.parse(raw) : null }; } catch { return { status: res.status, body: raw }; }
  };
}

/**
 * Admin-only pass-through to device-manager: `/api/dm/<path>` → `<path>` on the service.
 * The service owns validation; this layer adds authentication and records which user acted.
 */
export function registerDeviceRoutes(app: FastifyInstance, target: DeviceManagerTarget | DeviceManagerCall) {
  const call = typeof target === "function" ? target : deviceManager(app, target);

  app.route({
    method: ["GET", "POST", "PATCH", "DELETE"],
    url: "/api/dm/*",
    preHandler: requirePermission((req) => dmPermission(req.method, (req.params as { "*": string })["*"])),
    handler: async (req, reply) => {
      const rest = (req.params as { "*": string })["*"];
      const query = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";

      const hasBody = req.method !== "GET" && req.method !== "DELETE" && req.body !== undefined;
      try {
        const res = await call(req.method, rest + query, hasBody ? req.body : undefined, `console:${req.account!.username}`);
        reply.code(res.status);
        if (res.body === null) return reply.send();
        return typeof res.body === "string" ? reply.type("text/plain").send(res.body) : reply.send(res.body);
      } catch (error) {
        req.log.error({ error }, "device-manager unreachable");
        return reply.badGateway("Device manager service unavailable");
      }
    },
  });
}
