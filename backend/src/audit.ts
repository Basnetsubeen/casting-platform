import type { FastifyInstance } from "fastify";

/**
 * Records every non-GET request made by a signed-in user, after the response, with its status.
 * Sign-ins have no account yet and are recorded by the login route itself.
 */
export function registerAudit(app: FastifyInstance) {
  app.addHook("onResponse", async (req, reply) => {
    if (!req.account || req.method === "GET" || req.method === "HEAD") return;
    try {
      await app.users.addAudit({
        username: req.account.username,
        method: req.method,
        route: req.routeOptions.url ?? req.url,
        target: req.url,
        status: reply.statusCode,
      });
    } catch (error) {
      req.log.error({ error }, "could not write audit event");
    }
  });
}
