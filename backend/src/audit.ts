import type { FastifyInstance } from "fastify";

declare module "fastify" {
  interface FastifyRequest {
    /** What to write in the history instead of an address that holds a secret. */
    auditTarget?: string;
  }
}

/**
 * Records every non-GET request made by a signed-in user, after the response, with its status.
 * Sign-ins have no account yet and are recorded by the login route itself.
 */
export function registerAudit(app: FastifyInstance) {
  app.addHook("onResponse", async (req, reply) => {
    if (!req.account || req.method === "GET" || req.method === "HEAD") return;
    // Every key would be a line. Who opened a shell, and when, is recorded.
    if ([req.routeOptions.url, req.auditTarget].some((at) => /\/os-shell\/[^/]+\/(input|size)$/.test(at ?? "")) && reply.statusCode < 400) return;
    // One PUT per 8 MB chunk would bury everything else; start, finish and cancel are still recorded.
    if (req.method === "PUT" && (req.routeOptions.url === "/api/library/uploads/:id" ||
        (req.routeOptions.url === "/api/ops/workloads/images" && reply.statusCode < 400))) return;
    try {
      await app.users.addAudit({
        username: req.account.username,
        method: req.method,
        route: req.routeOptions.url ?? req.url,
        target: req.auditTarget ?? req.url,
        status: reply.statusCode,
      });
    } catch (error) {
      req.log.error({ error }, "could not write audit event");
    }
  });
}
