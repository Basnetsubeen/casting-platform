import type { FastifyInstance } from "fastify";
import { request } from "node:http";
import { z } from "zod";
import { requirePermission } from "./auth.js";

const ids = z.enum(["radius", "snmp", "pms"]);
const actions = z.enum(["start", "stop", "restart"]);
const response = z.object({
  service: ids,
  state: z.enum(["starting", "healthy", "degraded", "failed", "stopped"]),
  detail: z.string().max(100),
  starts: z.number().int().nonnegative(),
  since: z.string().datetime().nullable(),
  checked: z.string().datetime().nullable(),
  enabled: z.boolean(),
});
type Id = z.infer<typeof ids>;
type Action = z.infer<typeof actions>;
function control(id: Id, action?: Action) {
  return new Promise<z.infer<typeof response>>((resolve, reject) => {
    const req = request(
      {
        socketPath: "/run/catalog/" + id + "/service.sock",
        method: action ? "POST" : "GET",
        path: action ? "/" + action : "/",
        agent: false,
      },
      (res) => {
        let text = "";
        res.on("data", (buf) => {
          text += buf;
          if (text.length > 2048) req.destroy(Error("Invalid reply"));
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            const status = response.parse(JSON.parse(text));
            if (res.statusCode !== 200 || status.service !== id) throw Error("Unavailable");
            resolve(status);
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    const timer = setTimeout(() => req.destroy(Error("Service timeout")), action ? 8000 : 2000);
    req
      .on("close", () => clearTimeout(timer))
      .on("error", reject)
      .end();
  });
}
export function registerServices(app: FastifyInstance, send = control) {
  const path = "/api/ops/services";
  const guard = { preHandler: requirePermission("system.view") };
  app.get(path, guard, async (_, reply) => {
    reply.header("cache-control", "no-store");
    return Promise.all(
      ids.options.map(async (service) => {
        try {
          return await send(service);
        } catch {
          return { service, state: "unavailable" };
        }
      }),
    );
  });
  const pending = new Set<string>();
  app.post(path + "/:service/:action", guard, async (req, reply) => {
    if (req.account?.role !== "ADMINISTRATOR")
      return reply.forbidden("Only property administrators can manage services.");
    const input = z.object({ service: ids, action: actions }).safeParse(req.params);
    if (!input.success || req.body !== undefined)
      return reply.badRequest("Use an approved service action without options.");
    const { service, action } = input.data;
    if (pending.has(service)) return reply.conflict("A change is already in progress.");
    pending.add(service);
    try {
      const audit = {
        username: req.account.username,
        method: "CONTROL",
        route: path,
        target: service + "/" + action,
      };
      await app.users.addAudit({ ...audit, status: 202 });
      try {
        return await send(service, action);
      } catch {
        return reply.serviceUnavailable(
          "Could not confirm the service change. Refresh its status before retrying.",
        );
      }
    } finally {
      pending.delete(service);
    }
  });
}
