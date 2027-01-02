import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { HostTarget } from "../host-service.js";
import { registerOsShell } from "../os-shell.js";
import type { IdentityProof, Proof } from "./proof.js";

/**
 * A root shell on the hub's own server. Whoever has it controls every hotel, so nothing in the console can turn it on:
 * someone at the server installs the service and adds docker-compose.fleet-shell.yml.
 */
export function registerHubShell(app: FastifyInstance, admin: { preHandler: (q: FastifyRequest, r: FastifyReply) => Promise<unknown> }, proof: IdentityProof,
  target: HostTarget = { socketPath: process.env.OS_SHELL_SOCKET_PATH ?? "/run/os-shell/shell.sock" }, on = process.env.FLEET_HUB_SHELL === "1", every?: number) {
  // shortcut: kept in this process, so a restart asks everyone again. Share it if the hub ever runs as more than one.
  const proofs = new Map<string, Proof>();
  const keyOf = (req: FastifyRequest) => req.account!.id + " " + (req.staffSessionId ?? "");
  const mine = (req: FastifyRequest) => {
    const key = keyOf(req), p = proofs.get(key) ?? {};
    if (!proofs.has(key)) for (const [k, old] of proofs) if (!proof.fresh(old) && !(old.asked && Date.now() - old.asked.at < 5 * 60_000)) proofs.delete(k);
    proofs.set(key, p);
    return p;
  };
  app.get("/api/fleet/hub-shell", admin, async (req) => (on ? { on, ...proof.question(req, mine(req)) } : { on }));
  app.post("/api/fleet/hub-shell", admin, async (req, reply) => (on ? proof.prove(req, reply, mine(req)) : reply.conflict("The command line of this hub is off. It can only be turned on at the server itself.")));
  if (!on) return;
  app.register(async (r) => {
    r.addHook("preHandler", async (req, reply) => {
      await admin.preHandler(req, reply);
      if (reply.sent) return;
      const p = proofs.get(keyOf(req));
      if (!p || !proof.fresh(p)) return proof.again(reply);
      if (req.method === "POST") p.shell = Date.now();
    });
    registerOsShell(r, target, every, async (req) => proof.fresh(proofs.get(keyOf(req))) && (!app.staffSessions || await app.staffSessions.active(req.staffSessionId, req.account!)));
  });
}
