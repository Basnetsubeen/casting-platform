import dgram from "node:dgram";
import net from "node:net";
import tls from "node:tls";
import { X509Certificate } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { zodMessage } from "./zod-message.js";

const ID = "log-export", CURSOR = "log-export-cursor", BATCH = 500, EVERY = 15_000;
/** Rows are stamped before they are saved, so the newest seconds wait for the next round. */
const SETTLE = 3_000;

const certificate = (text: string) => { try { return !!new X509Certificate(text); } catch { return false; } };
const schema = z.object({
  enabled: z.boolean(),
  name: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$/, "Name this hotel with letters, numbers, dots and dashes, with no spaces"),
  host: z.string().trim().max(253).regex(/^[A-Za-z0-9.:-]*$/, "Enter a server name or address such as logs.example.com"),
  port: z.number({ message: "Enter a port from 1 to 65535" }).int("Enter a port from 1 to 65535").min(1, "Enter a port from 1 to 65535").max(65535, "Enter a port from 1 to 65535"),
  transport: z.enum(["tls", "tcp", "udp"]),
  format: z.enum(["json", "cef"]),
  /** Trusted instead of the public list, for a server with its own certificate. */
  ca: z.string().trim().max(20_000).refine((v) => !v || certificate(v), "Paste the certificate, starting with -----BEGIN CERTIFICATE-----"),
  threats: z.boolean(), changes: z.boolean(), alerts: z.boolean(),
}).partial();
export type LogExport = Required<z.infer<typeof schema>>;
const DEFAULTS: LogExport = { enabled: false, name: "hotel", host: "", port: 6514, transport: "tls", format: "json", ca: "", threats: true, changes: true, alerts: true };

export interface LogEvent { at: Date; kind: "threat" | "change" | "alert"; id: string; title: string; level: "critical" | "high" | "medium" | "low" | "info"; fields: Record<string, string | number | boolean | null | undefined> }
const SYSLOG = { critical: 2, high: 3, medium: 4, low: 5, info: 6 }, CEF = { critical: 10, high: 8, medium: 5, low: 3, info: 1 };
// Security messages, the audit log and system services, by their syslog numbers.
const FACILITY = { threat: 4, change: 13, alert: 3 };
const CEF_NAMES: Record<string, string> = { source: "src", destination: "dst", port: "dpt", count: "cnt", action: "act", user: "suser", method: "requestMethod", route: "request", status: "outcome", website: "dhost", detail: "msg", category: "cat" };
const oneLine = (text: string) => text.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim();

export function format(e: LogEvent, s: Pick<LogExport, "name" | "format">) {
  const fields = Object.entries(e.fields).filter((f): f is [string, string | number | boolean] => f[1] !== null && f[1] !== undefined && f[1] !== "");
  const head = (t: string) => oneLine(t).replace(/[\\|]/g, "\\$&"), value = (t: string) => oneLine(t).replace(/[\\=]/g, "\\$&");
  const body = s.format === "cef"
    ? `CEF:0|Hotel gateway|Console|1|${head(e.id)}|${head(e.title)}|${CEF[e.level]}|` + [["rt", e.at.getTime()], ...fields.map(([k, v]) => [CEF_NAMES[k] ?? k, v])].map(([k, v]) => `${k}=${value(String(v))}`).join(" ")
    : JSON.stringify({ kind: e.kind, id: e.id, title: oneLine(e.title), level: e.level, ...Object.fromEntries(fields.map(([k, v]) => [k, typeof v === "string" ? oneLine(v) : v])) });
  return `<${FACILITY[e.kind] * 8 + SYSLOG[e.level]}>1 ${e.at.toISOString()} ${s.name} gateway - ${e.kind} - ${body}`;
}

/** TCP and TLS count as sent once the whole batch is handed over. UDP gives no answer at all. */
export async function deliver(s: LogExport, lines: string[]) {
  if (s.transport === "udp") {
    const socket = dgram.createSocket(net.isIPv6(s.host) ? "udp6" : "udp4");
    try { for (const line of lines) await new Promise<void>((ok, no) => socket.send(line, s.port, s.host, (e) => (e ? no(e) : ok()))); }
    finally { socket.close(); }
    return;
  }
  // The length goes first, so a message can never be split or joined on the way (RFC 6587 and 5425).
  const data = lines.map((line) => `${Buffer.byteLength(line)} ${line}`).join("");
  await new Promise<void>((ok, no) => {
    const to = { host: s.host, port: s.port };
    const socket = s.transport === "tls" ? tls.connect({ ...to, ...(net.isIP(s.host) ? {} : { servername: s.host }), ...(s.ca ? { ca: s.ca } : {}) }) : net.connect(to);
    socket.setTimeout(10_000, () => socket.destroy(Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })));
    socket.on("error", no).on("finish", ok).on("close", () => no(new Error("The connection closed early."))).resume();
    socket.once(s.transport === "tls" ? "secureConnect" : "connect", () => socket.end(data));
  });
}

function reason(error: unknown, s: LogExport) {
  const { code = "", message = "" } = error as { code?: string; message?: string }, to = `${s.host}, port ${s.port}`;
  if (code === "ECONNREFUSED") return `Nothing accepts logs at ${to}.`;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return `The name ${s.host} can't be found.`;
  if (["ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH"].includes(code)) return `No answer from ${to}.`;
  if (/CERT|SELF_SIGNED|ISSUER|ALTNAME/.test(code)) return `The certificate of ${s.host} isn't trusted. Paste the certificate it was signed with.`;
  if (code.startsWith("ERR_SSL") || code === "EPROTO") return `${to} doesn't answer with TLS.`;
  return `Sending to ${to} failed. ${message}`.trim().slice(0, 300);
}

const threatRow = z.object({ sid: z.number(), at: z.number(), last: z.number(), count: z.number(), title: z.string(), category: z.string(), severity: z.string(), blocked: z.boolean(), outgoing: z.boolean(),
  network: z.string(), device: z.object({ ip: z.string() }), remote: z.string(), port: z.number().nullable(), host: z.string().nullish() });
const cursorSchema = z.object({ threats: z.number(), changes: z.number(), alerts: z.number() });
type Cursor = z.infer<typeof cursorSchema>;
const LEVELS: Record<string, LogEvent["level"]> = { critical: "critical", major: "high", high: "high", minor: "medium", medium: "medium", warning: "medium", low: "low", informational: "info" };
const level = (text: string) => LEVELS[text.toLowerCase()] ?? "medium";

/** Sends security events, staff changes and alerts to the hotel group's own log system. Guests' addresses never leave. */
export function registerLogExport(app: FastifyInstance, db: PrismaClient, security: (path: string) => Promise<unknown>, send = deliver, clock = Date.now) {
  let running: Promise<void> | null = null, lastSent: number | null = null, sent = 0, lastError: string | null = null;
  const load = async (): Promise<LogExport> => ({ ...DEFAULTS, ...((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as Partial<LogExport> | undefined) });
  const save = (id: string, payload: object) => db.siteConfig.upsert({ where: { id }, create: { id, payload }, update: { payload } });
  const from = (now: number): Cursor => ({ threats: now, changes: now, alerts: now });

  async function threats(after: number): Promise<{ events: LogEvent[]; next: number }> {
    const [events, status] = await Promise.all([security("/events"), security("/status")]);
    const rows = z.object({ threats: z.array(threatRow) }).parse(events).threats.filter((t) => t.last > after);
    const staff = new Set(z.object({ networks: z.array(z.object({ id: z.string(), mayOpen: z.boolean() })) }).parse(status).networks.filter((n) => n.mayOpen).map((n) => n.id));
    return { next: Math.max(after, ...rows.map((t) => t.last)), events: rows.map((t) => {
      const device = staff.has(t.network) ? t.device.ip : null;
      return { at: new Date(t.last), kind: "threat", id: String(t.sid), title: t.title, level: level(t.severity), fields: {
        action: t.blocked ? "blocked" : "reported", category: t.category, network: t.network, source: t.outgoing ? device : t.remote, destination: t.outgoing ? t.remote : device,
        port: t.port, website: staff.has(t.network) ? t.host : null, count: t.count } };
    }) };
  }
  async function changes(after: number, until: number): Promise<{ events: LogEvent[]; next: number }> {
    let rows = await db.auditEvent.findMany({ where: { at: { gt: new Date(after), lte: new Date(until) } }, orderBy: { at: "asc" }, take: BATCH });
    // A full batch may cut a moment in half. Leave that moment for the next one.
    const end = rows.at(-1)?.at.getTime();
    if (rows.length === BATCH && rows[0].at.getTime() !== end) rows = rows.filter((r) => r.at.getTime() !== end);
    // The route, never the address asked for, because addresses can hold room numbers and names.
    return { next: rows.at(-1)?.at.getTime() ?? after, events: rows.map((r) => ({ at: r.at, kind: "change", id: "change", title: `${r.method} ${r.route}`, level: r.status >= 400 ? "low" : "info",
      fields: { user: r.username, method: r.method, route: r.route, status: r.status } })) };
  }
  async function alerts(after: number, until: number): Promise<{ events: LogEvent[]; next: number }> {
    const time = { gt: new Date(after), lte: new Date(until) }, inside = (d: Date | null): d is Date => !!d && d > time.gt && d <= time.lte;
    const rows = await db.alert.findMany({ where: { OR: [{ openedAt: time }, { clearedAt: time }] } });
    const events = rows.flatMap((a) => {
      const line = (at: Date, action: string): LogEvent => ({ at, kind: "alert", id: a.kind, title: a.title, level: action === "cleared" ? "info" : level(a.severity), fields: { action, detail: a.detail } });
      return [...(inside(a.openedAt) ? [line(a.openedAt, "opened")] : []), ...(inside(a.clearedAt) ? [line(a.clearedAt, "cleared")] : [])];
    });
    return { next: until, events };
  }

  async function round() {
    const s = await load();
    if (!s.enabled || !s.host) return;
    const now = clock(), until = now - SETTLE;
    const saved = cursorSchema.safeParse((await db.siteConfig.findUnique({ where: { id: CURSOR } }))?.payload), cursor = saved.success ? saved.data : from(until);
    const next = { ...cursor }, events: LogEvent[] = [];
    let trouble: string | null = null;
    if (s.threats) try { const r = await threats(cursor.threats); events.push(...r.events); next.threats = r.next; }
      catch (error) { app.log.warn({ error }, "log export could not read security events"); trouble = "Security events can't be read, so they wait. The rest is being sent."; }
    else next.threats = until;
    if (s.changes) { const r = await changes(cursor.changes, until); events.push(...r.events); next.changes = r.next; } else next.changes = until;
    if (s.alerts) { const r = await alerts(cursor.alerts, until); events.push(...r.events); next.alerts = r.next; } else next.alerts = until;
    if (events.length) {
      try { await send(s, events.sort((a, b) => a.at.getTime() - b.at.getTime()).map((e) => format(e, s))); }
      catch (error) { lastError = reason(error, s); return; } // The place is kept, so nothing is skipped.
      sent += events.length; lastSent = now;
    }
    lastError = trouble;
    await save(CURSOR, next);
  }
  const run = () => (running ??= round().catch((error) => { app.log.error({ error }, "log export failed"); lastError = "The logs couldn't be read. The next try is in 15 seconds."; }).finally(() => { running = null; }));

  const view = (s: LogExport) => ({ ...s, lastSent, sent, lastError });
  app.get("/api/security/log-export", { preHandler: requirePermission("network.manage") }, async (_req, reply) => { reply.header("Cache-Control", "no-store"); return view(await load()); });
  app.put("/api/security/log-export", { preHandler: requirePermission("network.manage") }, async (req, reply) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const old = await load(), next = { ...old, ...parsed.data };
    if (next.enabled && !next.host) return reply.badRequest("Enter the log server first.");
    if (next.enabled && !next.threats && !next.changes && !next.alerts) return reply.badRequest("Choose at least one kind of event to send.");
    await running;
    // Starts from this moment. What happened while it was off isn't sent.
    if (next.enabled && !old.enabled) await save(CURSOR, from(clock()));
    await save(ID, next);
    lastError = null;
    return view(next);
  });
  app.post("/api/security/log-export/test", { preHandler: requirePermission("network.manage") }, async (_req, reply) => {
    const s = await load();
    if (!s.host) return reply.badRequest("Save the log server first.");
    try { await send(s, [format({ at: new Date(clock()), kind: "alert", id: "test", title: "Test message from the hotel console", level: "info", fields: { action: "test" } }, s)]); }
    catch (error) { return reply.badGateway(reason(error, s)); }
    return { message: s.transport === "udp" ? "Sent. UDP gives no answer, so check that the message arrived." : "Sent. The log server accepted the connection." };
  });

  let timer: NodeJS.Timeout | undefined;
  app.addHook("onClose", async () => { clearInterval(timer); await running; });
  return { run, start: () => { timer = setInterval(() => void run(), EVERY); timer.unref(); } };
}
