import { startAutomation } from "./automation.js";
import Fastify from "fastify";
import sensible from "@fastify/sensible";
import jwt from "@fastify/jwt";
import { prisma } from "../db.js";
import { PrismaUserStore, ensureBootstrapAdmin } from "../users.js";
import { registerUserRoutes } from "../user-routes.js";
import { registerAudit } from "../audit.js";
import { registerFleet } from "./routes.js";

// A separate process and database. No hotel routes, discovery or controllers.
const { FLEET_JWT_SECRET: secret, FLEET_ADMIN_PASSWORD: password } = process.env;
if (!secret || secret.length < 32 || !password || password.length < 14) {
  throw Error("Configure a separate fleet JWT secret (32+ characters) and bootstrap password (14+ characters).");
}
const app = Fastify({ logger: { redact: ["req.headers.authorization"] } });
app.register(sensible);
app.register(jwt, { secret });
app.decorate("users", new PrismaUserStore(prisma));
registerAudit(app);
registerUserRoutes(app, { fleet: true });
registerFleet(app, prisma);
app.get("/health", async () => ({ ok: true }));
app.setErrorHandler((cause, req, reply) => {
  const error = cause as Error & { statusCode?: number; code?: string };
  if (error.statusCode && error.statusCode < 500) return reply.send(error);
  req.log.error({ code: error.code }, "Fleet operation failed");
  return reply.code(500).send({ message: "Fleet service unavailable." });
});
await ensureBootstrapAdmin(app.users, process.env.FLEET_ADMIN_USERNAME || "admin", password);
startAutomation(app, prisma);
await app.listen({ host: process.env.FLEET_BIND || "127.0.0.1", port: Number(process.env.BACKEND_PORT || 4000) });
