import type { AuditRecord } from "../users.js";
import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

const fields: Record<string, string[]> = {
  "/fleet/security/hold": ["site", "reason", "cancelled", "ended", "observed"],
  "/fleet/security/release": ["site", "ticket", "heldAt"],
  "/fleet/consent/privilege": ["summary", "reviewer", "ref"],
  "/fleet/privilege/apply": ["account", "operation", "role", "revoked"],
  "/fleet/consent/transfer": ["site", "summary", "reviewer", "ref"],
  "/fleet/access/boundary": ["site", "revision", "cause", "reviewId"],
  "/fleet/audit/export": ["from", "until", "count", "sha256"],
};
// Most targets are raw request URLs or operator notes. Only export known
// structured metadata, never the generic target or query string.
function metadata(route: string, target: string | null) {
  if (!target || !Object.hasOwn(fields, route)) return undefined;
  try {
    const data = JSON.parse(target);
    return Object.fromEntries(fields[route].flatMap(key => {
      const v = data[key];
      return typeof v === "number" || (typeof v === "string" && v.length <= 256) ? [[key, v]] : [];
    }));
  } catch { return undefined; }
}
function batch(rows: AuditRecord[]) {
    const text = rows.map(({ id, at, username, method, route, status, target }) => JSON.stringify({
      id, at, username, method, route: route.split("?")[0], status, details: metadata(route, target),
    }) + "\n").join("");
    const sha256 = createHash("sha256").update(text).digest("hex");
    return { text, sha256 };
}

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
export function registerAuditExport(app: FastifyInstance, db: PrismaClient, admin: Guard) {
  app.get("/api/fleet/audit/forwarding", { preHandler: admin }, async (_, reply) => {
    const dest = destination();
    reply.header("Cache-Control", "no-store");
    if (!dest || dest === "invalid") return { state: dest ?? "off" };
    const pending = await db.auditEvent.findFirst({ where: { exportedAt: null, at: { gte: dest.from } },
      select: { at: true }, orderBy: { at: "asc" } });
    return { state: "enabled", from: dest.from, oldestPending: pending?.at ?? null };
  });
  app.post("/api/fleet/audit/export", { preHandler: admin, bodyLimit: 1024 }, async (req, reply) => {
    const range = z.strictObject({ from: z.string().datetime(), until: z.string().datetime() }).safeParse(req.body);
    if (!range.success) return reply.badRequest("Choose a UTC time range.");
    const from = new Date(range.data.from), until = new Date(range.data.until);
    if (!(until > from) || +until - +from > 31 * 86400000) return reply.badRequest("Choose a range of up to 31 days.");
    const rows = await db.auditEvent.findMany({ where: { at: { gte: from, lt: until } },
      orderBy: [{ at: "asc" }, { id: "asc" }], take: 10001 });
    if (rows.length > 10000) return reply.conflict("Over 10,000 events. Choose a shorter range. No records were exported.");
    const { text, sha256 } = batch(rows);
    await db.auditEvent.create({ data: { username: req.account!.username, method: "EXPORT", status: 200,
      route: "/fleet/audit/export", target: JSON.stringify({ from, until, count: rows.length, sha256 }) } });
    return reply.type("application/x-ndjson").header("Content-Disposition", 'attachment; filename="aurora-audit.ndjson"')
      .header("X-Audit-SHA256", sha256).header("X-Audit-Count", String(rows.length))
      .header("Cache-Control", "no-store").send(text);
  });
}

function destination() {
  const { FLEET_AUDIT_URL: url, FLEET_AUDIT_TOKEN: token, FLEET_AUDIT_FROM: from } = process.env;
  if (!url && !token && !from) return null;
  const endpoint = url && URL.canParse(url) ? new URL(url) : null;
  if (!endpoint || endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || !token || !/^[!-~]{32,1024}$/.test(token) ||
      !from || !z.string().datetime().safeParse(from).success) return "invalid";
  return { url: endpoint.href, token, from: new Date(from) };
}

// At least once. A late commit remains pending regardless of its event time.
// A sink must deduplicate by event id and acknowledge the exact bytes accepted.
export async function forwardAudit(db: PrismaClient, send = fetch) {
  const dest = destination();
  if (!dest || dest === "invalid") throw Error("Audit forwarding is not configured.");
  const rows = await db.auditEvent.findMany({ where: { exportedAt: null, at: { gte: dest.from } },
    orderBy: [{ at: "asc" }, { id: "asc" }], take: 500 });
  if (!rows.length) return 0;
  const { text, sha256 } = batch(rows);
  const response = await send(dest.url, {
    method: "POST", body: text, redirect: "error", signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/x-ndjson", "X-Audit-SHA256": sha256, Authorization: "Bearer " + dest.token },
  });
  await response.body?.cancel();
  if (!response.ok || response.headers.get("X-Audit-SHA256") !== sha256) throw Error("No matching audit receipt.");
  await db.auditEvent.updateMany({ where: { id: { in: rows.map(r => r.id) }, exportedAt: null }, data: { exportedAt: new Date() } });
  return rows.length;
}

export function startForwarding(app: FastifyInstance, db: PrismaClient) {
  const dest = destination();
  if (!dest) return;
  if (dest === "invalid") { app.log.error("Invalid fleet audit settings. Forwarding disabled."); return; }
  let stopped = false, failures = 0;
  async function tick() {
    let wait = 15000;
    try {
      if (await forwardAudit(db) === 500) wait = 1000;
      failures = 0;
    } catch {
      wait = Math.min(300000, 15000 * 2 ** Math.min(failures++, 5));
      app.log.warn("Audit delivery unconfirmed. Pending events will be retried.");
    }
    if (!stopped) timer = setTimeout(tick, wait).unref();
  }
  let timer = setTimeout(tick, 1000).unref();
  app.addHook("onClose", async () => { stopped = true; clearTimeout(timer); });
}
