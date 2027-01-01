import { readFileSync } from "node:fs";
import { loadDeviceTrust, reportListener } from "./transport.js";
import { startForwarding } from "./audit-export.js";
import { startImprovements } from "./improvements.js";
import { startAutomation } from "./automation.js";
import Fastify from "fastify";
import sensible from "@fastify/sensible";
import jwt from "@fastify/jwt";
import { prisma } from "../db.js";
import { PrismaUserStore, ensureBootstrapAdmin } from "../users.js";
import { registerSecond } from "./second-admin.js";
import { registerSessions } from "./sessions.js";
import { registerUserRoutes } from "../user-routes.js";
import { mfaKey } from "../mfa.js";
import { providersFromEnv, publicOrigin } from "../oidc.js";
import {registerSignInProtection,turnstileConfig} from "./sign-in-protection.js";
import { registerSsoRoutes } from "../sso-routes.js";
import { StaffSignIns } from "./staff-devices.js";
import { registerAudit } from "../audit.js";
import { inventoryCache, localInventoryCache } from "./inventory-cache.js";
import { registerFleet } from "./routes.js";
import { registerSite } from "./site.js";
import { registerShield } from "../shield.js";
import { registerMetrics } from "../alerts/telemetry.js";
import { auditDays, clearDaily } from "../record-keeping.js";
import { fleetMetrics } from "./metrics.js";

// A separate process and database. No hotel routes, discovery or controllers.
const { FLEET_JWT_SECRET: secret, FLEET_ADMIN_PASSWORD: password } = process.env;
if (!secret || secret.length < 32 || !password || password.length < 14) {
  throw Error("Configure a separate fleet JWT secret (32+ characters) and bootstrap password (14+ characters).");
}
const app = Fastify({ requestTimeout:30000,connectionTimeout:130000,keepAliveTimeout:5000,
  logger:{redact:["req.headers.authorization"],serializers:{
    req(req){return {method:req.method,url:req.url?.split("?")[0]};}
  }} });
app.register(sensible);
app.register(jwt, { secret });
app.decorate("users", new PrismaUserStore(prisma));
registerShield(app);
registerAudit(app);
const key = mfaKey(process.env.FLEET_MFA_KEY);
const providers = providersFromEnv(process.env);
const challenge=turnstileConfig(process.env);
const origin=providers.length||challenge||process.env.FLEET_PUBLIC_URL?publicOrigin(process.env.FLEET_PUBLIC_URL):"";
registerSignInProtection(app,{providers,challenge,origin});
registerSessions(app,prisma,origin);
registerUserRoutes(app, { fleet: true, mfaKey: key, sso: providers.length > 0 });
const devices = new StaffSignIns(providers, origin);
registerSsoRoutes(app, { providers, mfaKey: key, publicUrl:origin,siteKey:challenge?.siteKey, devices });
const trust = loadDeviceTrust(process.env);
const cache = process.env.FLEET_LOCAL_SOCKET_CACHE === "1"
  ? await localInventoryCache(app, secret)
  : await inventoryCache(app, process.env.FLEET_REDIS_URL, secret);
registerFleet(app, prisma, trust, cache, devices);
registerSecond(app,prisma,key,origin);
registerSite(app, prisma);
registerMetrics(app, fleetMetrics(prisma), process.env.FLEET_SCRAPE_SHA256, "FLEET_SCRAPE_SHA256");
const keep = auditDays(process.env.FLEET_AUDIT_DAYS), clearRecords = clearDaily(prisma, () => keep);
setInterval(() => { clearRecords().catch((err) => app.log.error(err, "Could not clear old records")); }, 3_600_000).unref();
app.get("/health", async () => ({ ok: true }));
app.setErrorHandler((cause, req, reply) => {
  const error = cause as Error & { statusCode?: number; code?: string };
  if (error.statusCode && error.statusCode < 500) return reply.send(error);
  req.log.error({ code: error.code }, "Fleet operation failed");
  return reply.code(500).send({ message: "Fleet service unavailable." });
});
await ensureBootstrapAdmin(app.users, process.env.FLEET_ADMIN_USERNAME || "admin", password);
startAutomation(app, prisma);
startImprovements(app,prisma);
startForwarding(app, prisma);
const tlsDir = process.env.FLEET_REPORT_TLS_DIR;
if (tlsDir) {
  const listener = reportListener(
    app,
    readFileSync(tlsDir + "/fullchain.pem"),
    readFileSync(tlsDir + "/privkey.pem"),
    trust,
  );
  app.addHook("onClose", async () => {
    listener.close();
  });
  await app.ready();
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(4443, process.env.FLEET_BIND || "127.0.0.1", () => {
      listener.off("error", reject);
      resolve();
    });
  });
}
await app.listen({ host: process.env.FLEET_BIND || "127.0.0.1", port: Number(process.env.BACKEND_PORT || 4000) });
