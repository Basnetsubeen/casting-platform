import { configRevision, staleConfig, conflictMessage } from "../config-revision.js";
import { randomUUID } from "node:crypto";
import type { FleetAlertRule, PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { smtp, type Send } from "../alerts/email.js";
import { mfaKey, seal, unseal } from "../mfa.js";
import { publicPost } from "../public-post.js";
import { smtpTransport } from "./notifications.js";
import { lockOrganisation } from "./units.js";
import { EVERYONE } from "./standards.js";

type Check = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
/** What a rule can be about, in the hub's own words. A hotel's own text is never sent. */
export const TOPICS: Record<string, { name: string; services: Record<string, string> }> = {
  offline: { name: "Hotel stopped reporting", services: { "fleet-reporting": "stopped reporting" } },
  internet: { name: "Internet and gateway", services: { "network-config-service": "gateway", "systemd-networkd": "network manager", nftables: "firewall", dnsmasq: "address service" } },
  wifi: { name: "Guest Wi-Fi", services: { "portal-service": "guest Wi-Fi service", "guest-check": "guest network test", "guest-wifi": "guests can’t get online" } },
  casting: { name: "Casting", services: { "casting-proxy": "casting service", "device-manager": "device manager", "guest-cast": "guests can’t cast", "guest-launch": "casting apps don’t open" } },
  tv: { name: "TV and IPTV", services: { "iptv-hls": "TV streaming", "iptv-probe": "TV signal probe", feeds: "TV channel feeds", "room-tvs": "room TVs", "tv-landing": "TV home page", "guest-iptv": "guests can’t watch TV" } },
  rooms: { name: "Room iPads and controls", services: { tablets: "room iPads", "guest-room": "room controls" } },
  system: { name: "Server, backups and hotel system link", services: { backend: "main service", cms: "hotel console", "pms-service": "hotel system link", backup: "backups", watchdog: "watchdog", "staff-webhook": "staff notifications" } },
};
const TOPIC_IDS = Object.keys(TOPICS), LABEL = new Map(Object.values(TOPICS).flatMap((t) => Object.entries(t.services)));

const emails = z.array(z.email()).min(1).max(10);
const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]*$/u);
const ruleBody = z.strictObject({
  name: text(60), enabled: z.boolean(), unitId: z.string().min(1).max(60), topics: z.array(z.enum(TOPIC_IDS as [string, ...string[]])).min(1).max(TOPIC_IDS.length),
  urgentOnly: z.boolean(), channel: z.enum(["email", "chat", "teams"]),
  /** Left out to keep the saved one: a web address is never sent back to the page. */
  target: z.string().trim().max(2000).optional(),
});

const GAP = 120_000;
type Deps = { env: NodeJS.ProcessEnv; send: Send; post: typeof publicPost };
const live: Deps = { env: process.env, send: smtp, post: publicPost };
const key = (d: Deps) => mfaKey(d.env.FLEET_MFA_KEY);
const mailReady = (d: Deps) => smtpTransport.safeParse(d.env).success;

async function tell(d: Deps, rule: Pick<FleetAlertRule, "id" | "channel" | "target">, subject: string, lines: string[]) {
  if (rule.channel === "email") {
    const t = smtpTransport.safeParse(d.env);
    if (!t.success) throw new Error("Email isn’t set up on this hub.");
    const c = t.data, body = [subject, ...lines].join("\n"), safe = (s: string) => s.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
    const refused = await d.send({ host: c.FLEET_SMTP_HOST, port: c.FLEET_SMTP_PORT, security: c.FLEET_SMTP_PORT === 465 ? "tls" : "starttls", from: c.FLEET_SMTP_FROM, user: c.FLEET_SMTP_USER, password: c.FLEET_SMTP_PASSWORD,
      hotelName: "Fleet", consoleUrl: "", recipients: rule.target.split(","), thresholdMinutes: 0, warnings: true }, { subject, text: body, html: `<p><strong>${safe(subject)}</strong></p><ul>${lines.map((l) => `<li>${safe(l)}</li>`).join("")}</ul>` })
      .catch(() => { throw new Error("The mail server didn’t take the message."); });
    // The others already have it, so sending again would only repeat it to them.
    return refused.length ? `The mail server refused ${refused.length} of ${rule.target.split(",").length} addresses.` : null;
  }
  const url = unseal(key(d), "alert:" + rule.id, rule.target).toString();
  await d.post(url, rule.channel === "chat" ? { text: [subject, ...lines.map((l) => "• " + l)].join("\n") } : { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: {
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4",
    body: [{ type: "TextBlock", text: subject, weight: "Bolder", wrap: true }, ...lines.map((l) => ({ type: "TextBlock", text: l, wrap: true, spacing: "Small" }))] } }] });
  return null;
}

const SHOWN = 15;
const listed = (rows: { hotel: string; service: string }[], end: string) => [
  ...rows.slice(0, SHOWN).map((r) => `${r.hotel}: ${LABEL.get(r.service) ?? r.service}${end}`), ...(rows.length > SHOWN ? [`and ${(rows.length - SHOWN).toLocaleString("en")} more${end}`] : [])];
const hotels = (n: number) => n.toLocaleString("en") + (n === 1 ? " alert" : " alerts");

/** Matches incidents to rules, then sends each rule one summary of what is new and what is fixed. */
export async function deliver(db: PrismaClient, now = new Date(), d: Deps = live) {
  const services = Object.fromEntries(Object.entries(TOPICS).map(([id, t]) => [id, Object.keys(t.services)]));
  await db.$executeRaw`
    INSERT INTO "FleetAlertSend" ("ruleId","incidentId",state)
    SELECT r.id,i.id,'new' FROM "FleetIncident" i JOIN "FleetHotel" h ON h.id=i."hotelId"
    JOIN "FleetAlertRule" r ON r.enabled AND (r."unitId"=${EVERYONE} OR r."unitId"=ANY(h.units))
      AND EXISTS (SELECT 1 FROM unnest(r.topics) t WHERE ${JSON.stringify(services)}::jsonb->t ? i.service)
      AND CASE WHEN r."urgentOnly" THEN i.escalated ELSE i.opened END >= r.since
    WHERE i.closed IS NULL AND i."ackAt" IS NULL AND i."goodAt" IS NULL AND NOT i.simulated
    ON CONFLICT DO NOTHING`;
  // Fixed, or taken on by someone, before anyone was told.
  await db.$executeRaw`UPDATE "FleetAlertSend" s SET state='done' FROM "FleetIncident" i WHERE i.id=s."incidentId" AND s.state='new' AND (i.closed IS NOT NULL OR i."ackAt" IS NOT NULL)`;
  const waiting = await db.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT r.id FROM "FleetAlertRule" r JOIN "FleetAlertSend" s ON s."ruleId"=r.id JOIN "FleetIncident" i ON i.id=s."incidentId"
    WHERE r.enabled AND r."nextAt"<=${now} AND (s.state='new' OR (s.state='told' AND i.closed IS NOT NULL)) LIMIT 200`;
  const one = async ({ id }: { id: string }) => {
    // Whoever moves the time on has the turn, so two hubs never send the same summary.
    const { count } = await db.fleetAlertRule.updateMany({ where: { id, enabled: true, nextAt: { lte: now } }, data: { nextAt: new Date(+now + GAP) } });
    if (!count) return;
    const rule = await db.fleetAlertRule.findUnique({ where: { id } });
    if (!rule) return;
    const rows = await db.$queryRaw<{ id: string; state: string; service: string; hotel: string; urgent: boolean }[]>`
      SELECT i.id,s.state,i.service,h.name AS hotel,i.escalated IS NOT NULL AS urgent FROM "FleetAlertSend" s JOIN "FleetIncident" i ON i.id=s."incidentId" JOIN "FleetHotel" h ON h.id=i."hotelId"
      WHERE s."ruleId"=${id} AND (s.state='new' OR (s.state='told' AND i.closed IS NOT NULL)) ORDER BY i.escalated NULLS LAST,h.name,i.service`;
    const fresh = rows.filter((r) => r.state === "new"), fixed = rows.filter((r) => r.state === "told"), urgent = fresh.filter((r) => r.urgent).length;
    if (!rows.length) return;
    const subject = [fresh.length ? `${hotels(fresh.length)}${urgent ? `, ${urgent.toLocaleString("en")} urgent` : ""}` : "", fixed.length ? `${fixed.length.toLocaleString("en")} fixed` : ""].filter(Boolean).join(", ") + ` (${rule.name})`;
    let error: string | null = null, sent = true;
    try { error = await tell(d, rule, subject, [...listed(fresh, ""), ...listed(fixed, ", fixed")]); } catch (e) { sent = false; error = (e as Error).message.slice(0, 200); }
    if (!sent) {
      const failures = rule.failures + 1;
      await db.fleetAlertRule.updateMany({ where: { id }, data: { failures, error, nextAt: new Date(+now + GAP * Math.min(2 ** Math.min(failures, 5), 15)) } });
      return;
    }
    await db.$transaction([
      db.fleetAlertSend.updateMany({ where: { ruleId: id, incidentId: { in: fresh.map((r) => r.id) } }, data: { state: "told" } }),
      db.fleetAlertSend.updateMany({ where: { ruleId: id, incidentId: { in: fixed.map((r) => r.id) } }, data: { state: "done" } }),
      db.fleetAlertRule.updateMany({ where: { id }, data: { failures: 0, error, sent: { increment: 1 }, sentAt: now } }),
    ]);
  };
  // A few at a time: one slow address can't hold up the others.
  const next = async () => { for (let w = waiting.pop(); w; w = waiting.pop()) await one(w); };
  await Promise.all(Array.from({ length: 8 }, next));
}

export function registerAlertRules(app: FastifyInstance, db: PrismaClient, manage: Check, d: Deps = live) {
  const root = "/api/fleet/alert-rules", admin = { preHandler: manage };
  const id = (req: FastifyRequest) => (req.params as { id: string }).id;
  const revision = (r: FleetAlertRule) =>
    configRevision(r.id, r.name, r.enabled, r.unitId, r.topics, r.urgentOnly, r.channel, r.target);
  const shown = ({ target, ...r }: FleetAlertRule) => ({ ...r, revision: revision({ ...r, target }), target: r.channel === "email" ? target : (() => { try { return new URL(unseal(key(d), "alert:" + r.id, target).toString()).hostname; } catch { return ""; } })() });
  app.get(root, admin, async () => ({ mailReady: mailReady(d), topics: Object.entries(TOPICS).map(([id, t]) => ({ id, name: t.name })), rules: (await db.fleetAlertRule.findMany({ orderBy: { name: "asc" } })).map(shown) }));

  const save = async (req: FastifyRequest, reply: FastifyReply, old: FleetAlertRule | null) => {
    if (old && staleConfig(req, revision(old))) return reply.conflict(conflictMessage);
    const body = ruleBody.safeParse(req.body);
    if (!body.success) return reply.badRequest("Give the rule a name, and choose what it is about.");
    const { target, ...b } = body.data, ruleId = old?.id ?? randomUUID(), same = old?.channel === b.channel && !target;
    let kept = old?.target ?? "";
    if (!same && b.channel === "email") {
      if (!mailReady(d)) return reply.badRequest("Email isn’t set up on this hub. Choose a chat channel, or set up email first.");
      const list = emails.safeParse((target ?? "").split(/[\s,;]+/).filter(Boolean));
      if (!list.success) return reply.badRequest("Enter 1 to 10 email addresses.");
      kept = [...new Set(list.data)].join(",");
    } else if (!same) {
      if (!/^https:\/\/[^\s@]+$/.test(target ?? "") || !URL.canParse(target!)) return reply.badRequest("Paste the full webhook address, starting with https://.");
      kept = seal(key(d), "alert:" + ruleId, Buffer.from(target!));
    }
    // What was already going on when the rule started, or was turned back on, is not news.
    const now = new Date(), since = old?.enabled || !b.enabled ? old?.since ?? now : now;
    const data = { ...b, topics: [...new Set(b.topics)], target: kept, since, nextAt: now, failures: 0, error: null, updatedBy: req.account!.username };
    // FleetAlertRule.unitId can also denote every hotel. Serialise the
    // reference check with unit deletion in lieu of a foreign key.
    const result = await db.$transaction(async tx => {
      await lockOrganisation(tx);
      if (b.unitId !== EVERYONE && !(await tx.fleetUnit.count({ where: { id: b.unitId } }))) return null;
      if (!old) return tx.fleetAlertRule.create({data:{id:ruleId,...data}});
      const updated = await tx.fleetAlertRule.updateMany({where:{id:old.id,updatedAt:old.updatedAt},data});
      return updated.count ? tx.fleetAlertRule.findUniqueOrThrow({where:{id:old.id}}) : false;
    });
    if (result === null) return reply.badRequest("That part of the organisation no longer exists.");
    if (!result) return reply.conflict("This rule changed. Reopen it to see the latest settings.");
    return shown(result);
  };
  const found = async (req: FastifyRequest, reply: FastifyReply) => (await db.fleetAlertRule.findUnique({ where: { id: id(req) } })) ?? (reply.notFound("That rule no longer exists."), null);
  app.post(root, admin, async (req, reply) => ((await db.fleetAlertRule.count()) >= 500 ? reply.badRequest("Use at most 500 rules.") : save(req, reply, null)));
  app.put(root + "/:id", admin, async (req, reply) => { const old = await found(req, reply); return old ? save(req, reply, old) : reply; });
  app.post(root + "/:id/delete", admin, async (req, reply) => {
    const old = await found(req, reply);
    if (!old) return reply;
    if (staleConfig(req, revision(old))) return reply.conflict(conflictMessage);
    const removed = await db.fleetAlertRule.deleteMany({ where: { id: old.id, updatedAt: old.updatedAt } });
    return removed.count ? { id: old.id } : reply.conflict(conflictMessage);
  });
  app.post(root + "/:id/test", admin, async (req, reply) => {
    const rule = await found(req, reply);
    if (!rule) return reply;
    if (staleConfig(req, revision(rule))) return reply.conflict(conflictMessage);
    try { return { warning: await tell(d, rule, `Test from ${rule.name}`, ["Alerts from this rule will arrive here."]) }; } catch (e) { return reply.badGateway((e as Error).message); }
  });
}
