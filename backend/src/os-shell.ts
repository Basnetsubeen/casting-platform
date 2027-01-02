import { Readable } from "node:stream";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Agent, fetch } from "undici";
import { credentialVersion, requirePermission } from "./auth.js";
import { hostService, type HostTarget } from "./host-service.js";
import { permissionsFor } from "./permissions.js";

const DOWN = "The shell service isn’t running on this device.";

/** Everyone at the hub arrives under one id, so their name keeps their shells apart. */
const ownerOf = (a: { id: string; username: string }) => encodeURIComponent(a.id === "fleet-relay" ? a.username : a.id);

/**
 * The root shell in the console. The service on the device does what it is told, so this is the only guard:
 * an administrator's sign-in, checked on every request and again while a shell is on screen.
 */
export function registerOsShell(app: FastifyInstance, target: HostTarget, every = 10_000,
  /** Another reason to close the screen: false once this person may no longer look. */
  may: (req: FastifyRequest) => boolean | Promise<boolean> = () => true) {
  const { call, answer } = hostService(app, target, DOWN), agent = new Agent({ connect: { socketPath: target.socketPath } });
  app.addHook("onClose", async () => { await agent.destroy(); });
  const at = (req: FastifyRequest, what = "", more = "") => `/shells/${encodeURIComponent((req.params as { id: string }).id)}${what}?owner=${ownerOf(req.account!)}${more}`;

  app.post("/api/os-shell", { preHandler: requirePermission("system.shell") }, (req, reply) => answer(req, reply, () => call("/shells?owner=" + ownerOf(req.account!), "POST", req.body ?? {})));
  app.post("/api/os-shell/:id/input", { preHandler: requirePermission("system.shell") }, (req, reply) => answer(req, reply, () => call(at(req, "/input"), "POST", req.body ?? {})));
  app.put("/api/os-shell/:id/size", { preHandler: requirePermission("system.shell") }, (req, reply) => answer(req, reply, () => call(at(req, "/size"), "PUT", req.body ?? {})));
  app.delete("/api/os-shell/:id", { preHandler: requirePermission("system.shell") }, (req, reply) => answer(req, reply, () => call(at(req), "DELETE")));

  app.get("/api/os-shell/:id/output", { preHandler: requirePermission("system.shell") }, async (req, reply) => {
    const from = Number((req.query as { from?: string }).from ?? 0), over = new AbortController(), me = req.account!;
    if (!Number.isSafeInteger(from) || from < 0) return reply.badRequest("That request isn’t right.");
    reply.raw.once("close", () => over.abort());
    let res;
    try { res = await fetch("http://localhost" + at(req, "/output", "&from=" + from), { dispatcher: agent, signal: over.signal }); }
    catch (error) { req.log.error({ error }, DOWN); return reply.badGateway(DOWN); }
    if (!res.ok || !res.body) return reply.code(res.status).send(await res.json());
    // The way to the hub carries whole answers only: what there is now, or within ten seconds. The page then asks for the next piece.
    if (me.id === "fleet-relay") {
      let said = "";
      try { for await (const piece of res.body) if ((said += Buffer.from(piece as Uint8Array).toString()).includes("\n")) break; }
      finally { over.abort(); }
      return reply.type("application/x-ndjson").send(said.slice(0, said.lastIndexOf("\n") + 1));
    }
    // Signing out elsewhere, a changed role or an ended sign-in closes the screen too. The page then asks again with its newest sign-in.
    const ends = ((await req.jwtVerify()) as { exp?: number }).exp ?? Infinity;
    const watch = setInterval(() => void app.users.findById(me.id).then(async (now) => {
      if (!await may(req) || Date.now() / 1000 > ends || !now?.active || credentialVersion(now) !== credentialVersion(me) || !permissionsFor(now.role).includes("system.shell")) over.abort();
    }).catch(() => over.abort()), every);
    const body = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
    body.on("error", () => reply.raw.destroy());
    reply.raw.once("close", () => { clearInterval(watch); body.destroy(); });
    // no-transform: compression would hold back what was printed.
    return reply.type("application/x-ndjson").header("Cache-Control", "no-store, no-transform").header("X-Accel-Buffering", "no").send(body);
  });
}
