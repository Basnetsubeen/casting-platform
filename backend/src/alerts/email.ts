import { createTransport } from "nodemailer";
import type { Alert, PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { zodMessage } from "../zod-message.js";

const ID = "alerts";
const MIN = 60_000;
const HOUR = 60 * MIN;
export const REMIND_MS = 4 * HOUR;
const PER_HOUR = 20;

const PORT = "Enter a port from 1 to 65535";
const MINUTES = "Enter a number of minutes from 0 to 60";
const PEOPLE = "Enter up to 10 email addresses";
const ADDRESS = "Enter the console address starting with https:// or http://";
const schema = z.object({
  hotelName: z.string().trim().max(80, "Keep the hotel name to 80 characters").regex(/^[^\p{Cc}]*$/u, "Remove line breaks from the hotel name"),
  consoleUrl: z.string().trim().max(200, ADDRESS).url(ADDRESS).regex(/^https?:\/\//i, ADDRESS).or(z.literal("")),
  host: z.string().trim().max(253).regex(/^[A-Za-z0-9.:_-]*$/, "Enter a mail server name such as mail.example.com"),
  port: z.number({ message: PORT }).int(PORT).min(1, PORT).max(65535, PORT),
  security: z.enum(["starttls", "tls", "none"]),
  user: z.string().trim().max(254),
  password: z.string().max(500).nullable(),
  from: z.string().trim().email("Enter a From email address").or(z.literal("")),
  recipients: z.array(z.string().trim().email(PEOPLE), { message: PEOPLE }).max(10, PEOPLE),
  thresholdMinutes: z.number({ message: MINUTES }).int(MINUTES).min(0, MINUTES).max(60, MINUTES),
  warnings: z.boolean(),
}).partial();
export type EmailSettings = Omit<Required<z.infer<typeof schema>>, "password"> & { password: string };
export type Message = { subject: string; text: string; html: string };
/** Returns the addresses the server refused. Throws when nobody got the message. */
export type Send = (s: EmailSettings, m: Message) => Promise<string[]>;

const DEFAULTS: EmailSettings = { hotelName: "", consoleUrl: "", host: "", port: 587, security: "starttls", user: "",
  password: "", from: "", recipients: [], thresholdMinutes: 5, warnings: true };

export async function loadEmail(db: PrismaClient): Promise<EmailSettings> {
  const row = await db.siteConfig.findUnique({ where: { id: ID } });
  return { ...DEFAULTS, ...(row?.payload as Partial<EmailSettings> | undefined) };
}
const ready = (s: EmailSettings) => !!(s.hotelName && s.host && s.from && s.recipients.length);

export const smtp: Send = async (s, m) => {
  const transport = createTransport({ host: s.host, port: s.port, secure: s.security === "tls",
    requireTLS: s.security === "starttls", ignoreTLS: s.security === "none",
    auth: s.user ? { user: s.user, pass: s.password } : undefined,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 10_000 });
  try { return (await transport.sendMail({ from: s.from, to: s.recipients, ...m })).rejected.map(String); }
  finally { transport.close(); }
};

/** What went wrong, in words for the settings page. */
function reason(error: unknown, s: EmailSettings): string {
  const { code, message } = error as { code?: string; message?: string };
  if (code === "EAUTH") return "The mail server refused the user name or password.";
  if (code === "ETLS") return "The mail server did not accept a secure connection. Check the security setting.";
  if (["ECONNECTION", "ETIMEDOUT", "EDNS", "ESOCKET"].includes(code ?? "")) return `Could not connect to ${s.host}:${s.port}. ${message ?? ""}`.trim().slice(0, 300);
  return (message || "The mail server refused the message.").slice(0, 300);
}

export const escape = (t: string) => t.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
export function lasted(ms: number) {
  const m = Math.max(0, Math.round(ms / MIN));
  return m < 60 ? `${m} min` : m < 2880 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} days`;
}
function compose(s: EmailSettings, subject: string, items: { title: string; lines: string[] }[]): Message {
  const link = s.consoleUrl && s.consoleUrl.replace(/\/+$/, "") + "/system/monitor";
  return {
    subject: `[${s.hotelName}] ${subject}`,
    text: [...items.map(i => [i.title, ...i.lines].join("\n")), link && `Open the console: ${link}`, s.hotelName].filter(Boolean).join("\n\n"),
    html: `<div style="font-family:sans-serif;font-size:15px;line-height:1.5">`
      + items.map(i => `<p><strong>${escape(i.title)}</strong>${i.lines.map(l => "<br>" + escape(l)).join("")}</p>`).join("")
      + (link && `<p><a href="${escape(link)}">Open the console</a></p>`) + `<p>${escape(s.hotelName)}</p></div>`,
  };
}

export function registerAlertEmail(app: FastifyInstance, db: PrismaClient, send: Send = smtp) {
  // shortcut: the hourly count, pause and back-off live in memory, so a backend restart resets them.
  let sent: number[] = [];
  let pausedUntil = 0;
  let retryAt = 0;
  let failures = 0;
  let lastError: { at: string; message: string } | null = null;
  let running = false;

  /** Sends one message and returns whether the alerts in it were told. Never throws. */
  async function deliver(s: EmailSettings, message: Message, now: number): Promise<boolean> {
    sent = sent.filter(t => t > now - HOUR);
    const last = sent.length >= PER_HOUR;
    if (last) message = compose(s, "More alerts — open the console", [{ title: "More alerts are waiting in the console.",
      lines: [`${PER_HOUR} emails went out in the last hour. Alert emails are paused for an hour.`] }]);
    try {
      const refused = await send(s, message);
      lastError = refused.length ? { at: new Date(now).toISOString(), message: "Refused by the mail server: " + refused.join(", ") } : null;
      failures = 0;
    } catch (error) {
      lastError = { at: new Date(now).toISOString(), message: reason(error, s) };
      retryAt = now + Math.min(16, 2 ** failures++) * MIN;
      app.log.warn({ reason: lastError.message }, "Alert email failed");
      return false;
    }
    if (last) { sent = []; pausedUntil = now + HOUR; return false; }
    sent.push(now);
    return true;
  }

  /** Called after each monitoring cycle. */
  async function run(now = Date.now()) {
    if (running || now < retryAt || now < pausedUntil) return;
    running = true;
    try {
      const s = await loadEmail(db);
      if (!ready(s)) return;
      const open = await db.alert.findMany({ where: { clearedAt: null, ackAt: null, ...(!s.warnings && { severity: "critical" }) },
        orderBy: [{ severity: "asc" }, { openedAt: "asc" }] });
      // Anything reaching the threshold within the next minute joins the same email.
      const due = (a: Alert, early = 0) => {
        // remindedAt is the last email, or is set back when an alert turns critical (monitor.ts).
        if (a.remindedAt && a.remindedAt.valueOf() > now - REMIND_MS) return false;
        if (!a.emailedAt && (a.key?.startsWith("isolation:") || a.key?.startsWith("cable:pair:")) && a.severity === "critical") return true;
        if (!a.emailedAt) return a.openedAt.valueOf() <= now - s.thresholdMinutes * MIN + early;
        return a.severity === "critical";
      };
      const batch = open.some(a => due(a)) ? open.filter(a => due(a, MIN)) : [];
      if (batch.length) {
        const message = compose(s, batch.length === 1 ? batch[0].title : `${batch.length} alerts`, batch.map(a => ({
          title: a.title, lines: [a.detail, (a.emailedAt ? "Still open. " : "") + `Started ${lasted(now - a.openedAt.valueOf())} ago`] })));
        if (!await deliver(s, message, now)) return;
        const at = new Date(now);
        await db.alert.updateMany({ where: { id: { in: batch.map(a => a.id) } }, data: { remindedAt: at, emailedAt: at } });
      }
      // A fault returning within ten minutes reopens the same alert, so "resolved" waits until that window has passed.
      const resolved = await db.alert.findMany({ where: { emailedAt: { not: null }, resolvedEmailedAt: null,
        clearedAt: { lt: new Date(now - 10 * MIN), gt: new Date(now - 24 * HOUR) } }, orderBy: { clearedAt: "asc" } });
      if (resolved.length) {
        const message = compose(s, resolved.length === 1 ? `Resolved: ${resolved[0].title}` : `${resolved.length} alerts resolved`,
          resolved.map(a => ({ title: a.title, lines: [`Resolved after ${lasted(a.clearedAt!.valueOf() - a.openedAt.valueOf())}`] })));
        if (await deliver(s, message, now))
          await db.alert.updateMany({ where: { id: { in: resolved.map(a => a.id) } }, data: { resolvedEmailedAt: new Date(now) } });
      }
    } catch (error) {
      app.log.error({ error }, "Alert email cycle failed");
    } finally { running = false; }
  }

  /** One message outside the alert list, within the same hourly limit. False when it could not go out. */
  async function notify(subject: string, lines: string[], now = Date.now()) {
    const s = await loadEmail(db);
    if (!ready(s) || now < retryAt || now < pausedUntil) return false;
    return deliver(s, compose(s, subject, [{ title: subject, lines }]), now);
  }

  /** One message to people the hotel chose, apart from the alert list and its hourly limit. Says in words why it could not go out. */
  async function mail(to: string[], build: (s: EmailSettings) => Message): Promise<{ sent: boolean; error: string | null }> {
    const s = { ...await loadEmail(db), recipients: to };
    if (!ready(s)) return { sent: false, error: "Set the hotel name, mail server and From address under System, Alert email first." };
    try {
      const refused = await send(s, build(s));
      return { sent: refused.length < to.length, error: refused.length ? "Refused by the mail server: " + refused.join(", ") : null };
    } catch (error) { return { sent: false, error: reason(error, s) }; }
  }

  const guard = requirePermission("config.manage");
  const opts = { onRequest: guard, preHandler: guard };
  const path = "/api/admin/alerts/email";
  const view = ({ password, ...s }: EmailSettings) => ({ ...s, passwordSet: !!password, ready: ready({ ...s, password }), lastError });
  app.get(path, opts, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    return view(await loadEmail(db));
  });
  app.put(path, opts, async (req, reply) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const { password, ...rest } = parsed.data;
    const old = await loadEmail(db);
    const payload = { ...old, ...rest, password: password === null ? "" : password || old.password };
    // Otherwise the saved password could be sent to a server of someone's choosing.
    if (password === undefined || password === "") {
      if (old.password && (["host", "port", "security", "user"] as const).some(k => payload[k] !== old[k]))
        return reply.badRequest("Enter the mail password again after changing the mail server or user name.");
    }
    await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } });
    retryAt = failures = 0;
    lastError = null;
    return view(payload);
  });
  app.post(path + "/test", opts, async (_req, reply) => {
    const s = await loadEmail(db);
    if (!ready(s)) return reply.badRequest("Save the hotel name, mail server, From address and a recipient first.");
    try {
      const refused = await send(s, compose(s, "Test email", [{ title: "Alert emails are working.", lines: ["Sent from the hotel console."] }]));
      if (refused.length) return reply.badGateway("Refused by the mail server: " + refused.join(", "));
    } catch (error) { return reply.badGateway(reason(error, s)); }
    return { ok: true };
  });
  return { run, notify, mail };
}
