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
  registerWorkloads(app);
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

const workloadName = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const operation = z.enum(["deploy", "start", "stop", "restart", "remove"]);
const workload = z.object({
  name: workloadName,
  image: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  state: z.enum(["approved", "created", "running", "restarting", "exited", "dead", "paused", "blocked"]),
  health: z.enum(["starting", "healthy", "unhealthy", "none"]),
  network: z.string().max(64),
  memory: z.number().int().positive(),
  cpu: z.number().positive(),
  persistent: z.boolean(),
});
type Task = { name: string; action: z.infer<typeof operation> };

function workloads(task?: Task) {
  return new Promise<z.infer<typeof workload>[]>((resolve, reject) => {
    const req = request({
      socketPath: "/run/casting-workloads/control.sock",
      method: task ? "POST" : "GET",
      path: task ? "/" + task.name + "/" + task.action : "/",
      agent: false,
    }, (res) => {
      let body = "";
      res.on("data", chunk => {
        body += chunk;
        if (body.length > 32768) req.destroy(Error("Oversized reply"));
      });
      res.on("error", reject);
      res.on("end", () => {
        try {
          if (res.statusCode !== 200) throw Error("Workload unavailable");
          resolve(z.array(workload).max(64).parse(JSON.parse(body)));
        } catch (e) { reject(e); }
      });
    });
    const timer = setTimeout(() => req.destroy(Error("Workload timeout")), task ? 90000 : 15000);
    req.on("close", () => clearTimeout(timer)).on("error", reject).end();
  });
}

export function registerWorkloads(app: FastifyInstance, dispatch = workloads) {
  const path = "/api/ops/workloads";
  const guard = { preHandler: requirePermission("system.view") };
  app.get(path, guard, async (_, reply) => {
    reply.header("cache-control", "no-store");
    try { return await dispatch(); }
    catch { return reply.serviceUnavailable("Custom containers require an enabled appliance host."); }
  });
  app.post(path + "/:name/:action", guard, async (req, reply) => {
    if (req.account?.role !== "ADMINISTRATOR") return reply.forbidden("Property administrator required.");
    const parsed = z.object({ name: workloadName, action: operation }).safeParse(req.params);
    if (!parsed.success || req.body !== undefined) return reply.badRequest("Choose a registered container and action.");
    const { name, action } = parsed.data;
    await app.users.addAudit({ username: req.account.username, method: "CONTROL", route: path,
      target: name + "/" + action, status: 202 });
    try { return await dispatch(parsed.data); }
    catch { return reply.serviceUnavailable("Action unconfirmed. Refresh and check the appliance workload journal."); }
  });
}
