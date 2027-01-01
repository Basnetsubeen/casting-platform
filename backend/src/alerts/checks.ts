import { gateway, gatewayStatus, cableAlerts } from "./gateway.js";
import { ruleProblem, ruleAdvice } from "./inspection.js";
import { securitySample, securityFindings } from "./security.js";
import { resources, type Resources } from "./quality.js";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { Agent, fetch } from "undici";
import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import type { ChannelHealth } from "../iptv/routes.js";
import { readStatus } from "../backup-status.js";
import type { CheckResult, Condition } from "./engine.js";

const labels: Record<string, string> = {
  "casting-proxy": "Cast discovery", "network-config-service": "Gateway controller",
  "device-manager": "Device manager", "portal-service": "Guest Wi-Fi",
  "security-service": "Traffic security", "device-status": "Device and ports", "guest-check": "Guest networks",
  "iptv-probe": "IPTV signal checks", "iptv-hls": "TV streaming", "headend-service": "TV headend", "pms-service": "Property system",
  backend: "Property API", cms: "Staff console", "tv-landing": "TV home",
  dnsmasq: "DHCP and DNS", nftables: "Firewall service", "systemd-networkd": "Network manager",
};
const reportSchema = z.object({
  resources: resources.optional().catch(undefined),
  at: z.number(), maintenance: z.boolean(),
  webhook: z.enum(["invalid", "waiting", "retrying", "delivered"]).optional(),
  services: z.record(z.string(), z.object({ ok: z.boolean(), attempts: z.array(z.number()).max(2) })),
  events: z.array(z.object({ at: z.number(), name: z.string(), action: z.enum(["failed","restored","requested","submitted","rejected"]) })).max(100),
});
type Host = z.infer<typeof reportSchema>;
export type Reading = { id: string; name: string; state: "up" | "down" | "unknown" | "warning"; detail: string; incomplete?: boolean };
export type FeedCounts = { primary: number; standbyLost: number; backup: number; down: number; unchecked: number };
export type Snapshot = CheckResult & {
  resources?: Resources; hostAt?:number;
  cableImpact?: ReturnType<typeof cableAlerts>["impact"];
  feeds?: FeedCounts;
  services: Reading[]; recovery: "paused" | "active" | "unavailable" | "observe";
  events: { at: number; name: string; action: string }[];
};

export function webhookReading(status: Host["webhook"]): Reading | undefined {
  if (!status) return;
  const base = { id: "staff-webhook", name: "Staff alert delivery" };
  switch (status) {
    case "invalid": return { ...base, state: "warning", detail: "Check the appliance webhook settings and HTTPS address." };
    case "retrying": return { ...base, state: "warning", detail: "Delivery failed. The appliance will retry automatically." };
    case "waiting": return { ...base, state: "unknown", detail: "Configured. No delivery confirmed yet." };
    case "delivered": return { ...base, state: "up", detail: "Last delivery accepted by the receiver." };
  }
}

// Newer than some installed watchdogs, so a report without them still counts.
const RECENT = ["security-service", "device-status", "guest-check"];
async function hostReport(now: number): Promise<Host | null> {
  try {
    const data = reportSchema.parse(JSON.parse(await readFile("/run/casting-monitor/status.json", "utf8")));
    const age = now - data.at * 1000;
    return age >= -10000 && age < 100000 && Object.keys(labels).every(k => data.services[k] || RECENT.includes(k)) ? data : null;
  } catch { return null; }
}

const equipmentHealth = z.object({ total: z.number(), offline: z.number(), faults: z.number(), unknown: z.number() });
/** Counts only: names and addresses stay on the page itself. */
export function equipmentWarning(e?: z.infer<typeof equipmentHealth>): string | undefined {
  if (!e || !(e.offline || e.faults)) return;
  const of = ` of ${e.total} switches and access points `, fault = (n: number) => (n === 1 ? "has a fault." : "have a fault.");
  return [e.offline && e.offline + of + "stopped answering.", e.faults && e.faults + (e.offline ? " " : of) + fault(e.faults)].filter(Boolean).join(" ") + " Open Network, Switches and access points.";
}

const airHealth = z.object({ copies: z.number(), plugged: z.number(), off: z.number(), unread: z.boolean() });
/** Counts only, like the switches. */
export function airWarning(a?: z.infer<typeof airHealth>): string | undefined {
  if (!a) return;
  const some = (n: number, one: string, more: string) => n > 0 && `${n} ${n === 1 ? one : more}.`;
  const said = [some(a.copies, "access point that isn’t yours uses the hotel’s Wi-Fi name", "access points that aren’t yours use the hotel’s Wi-Fi name"), some(a.plugged, "unknown access point is on a hotel cable", "unknown access points are on a hotel cable"),
    some(a.off, "access point doesn’t answer its controller", "access points don’t answer their controller"), a.unread && "The Wi-Fi controller can’t be read."].filter(Boolean);
  return said.length ? said.join(" ") + " Open Network, Wi-Fi radio." : undefined;
}

type Endpoint = { name: string; socket?: string; url?: string; path: string };
const streaming = z.object({
  running: z.number(), encoderReason: z.string().optional(),
  channels: z.array(z.object({ id: z.string().optional(), source: z.string().optional(),
    state: z.string(), failover: z.boolean().optional() })).optional(),
});
const checks: Record<string, z.ZodTypeAny> = {
  "network-config-service": gateway,
  "casting-proxy": z.object({ ok: z.literal(true) }),
  // Absent from an older device manager.
  "device-manager": z.object({ ok: z.literal(true), equipment: equipmentHealth.optional(), air: airHealth.optional(), overdueStops: z.number().int().nonnegative().optional() }),
  "portal-service": z.object({ ready: z.boolean() }),
  "pms-service": z.object({ state: z.enum(["off", "connecting", "connected", "error"]) }),
  "security-service": z.object({ state: z.enum(["off", "starting", "running", "down"]), error: z.string().nullable(),
    infected: z.number(), rules: z.object({ error: z.string().nullable() }) }),
  "device-status": z.object({ problems: z.array(z.object({ id: z.string(), level: z.string(), what: z.string() })) }),
  "iptv-hls": streaming,
  "headend-service": z.object({ engine: z.string().nullable(), sending: z.boolean(),
    inputs: z.array(z.object({ state: z.string() })), services: z.array(z.object({ state: z.string(), on: z.enum(["main", "backup"]) })) }),
  "iptv-probe": z.object({ results: z.record(z.string(), z.unknown()) }),
  "guest-check": z.object({ report: z.object({ last: z.object({ read: z.boolean(),
    networks: z.array(z.object({ state: z.enum(["failed","ok","skipped"]), checks: z.array(z.object({ id: z.string(), ok: z.boolean().nullable() })) })) }).nullable() }).nullable() }),
};
/** What the pretend guest found, in our own words. Names and addresses stay on its page. */
const GUEST_TESTS: Record<string, string> = { address: "getting an address", names: "finding websites", page: "the sign-in page", closed: "internet without signing in", internet: "the internet", staff: "staff pages open to guests", devices: "hotel devices open to guests", control: "staff controls open to guests", space: "few free addresses" };
const NOT_TESTED = "No guest network could be tested";

type Poll = { cable?:ReturnType<typeof cableAlerts>; required: boolean; now: number; observations: Map<string,string>; lineup: Promise<Channel[]> };
async function inspect(e: Endpoint, poll: Poll): Promise<Reading> {
  const {required, now, observations, lineup}=poll;
  const started = performance.now();
  const row = (state: Reading["state"], detail: string): Reading => ({ id: e.name, name: labels[e.name], state, detail });
  // The gateway controller answers for the pretend guest, and raises its own alert when it stops.
  const fault = (detail: string) => (e.name === "guest-check" ? row("unknown", "Status unavailable") : row("down", detail));
  if (!required && !e.url && (!e.socket || !existsSync(e.socket))) return row("unknown", "No local service connected");
  const agent = !e.url && e.socket ? new Agent({ connect: { socketPath: e.socket } }) : undefined;
  try {
    const res = await fetch((e.url || "http://localhost").replace(/\/$/, "") + e.path,
      { dispatcher: agent, signal: AbortSignal.timeout(3000), redirect: "error" });
    if (!res.ok) { await res.body?.cancel(); return fault("Service returned an error"); }
    const data = await res.json();
    const parsed = checks[e.name].safeParse(data);
    if (!parsed.success) return fault("Invalid service response");
    if (e.name === "network-config-service") {
      const received = now + Math.ceil(performance.now() - started);
      poll.cable=cableAlerts(parsed.data as z.infer<typeof gateway>,received);
      const status = gatewayStatus(parsed.data as z.infer<typeof gateway>, received);
      if (status.observation) observations.set("service:" + e.name, status.observation);
      return row(status.state, status.detail);
    }
    const fields = data as Record<string, unknown>;
    if (e.name === "portal-service" && !fields.ready) return row("down", "Guest portal is not ready. Check gateway policies.");
    if (e.name === "pms-service") {
      if (fields.state === "off") return row("unknown", "Adapter disabled");
      if (fields.state === "connecting") return row("warning", "Connecting to the property system. Check the adapter if this persists.");
      if (fields.state === "error") return row("down", "Property link failed. Check the PMS integration.");
    }
    if (e.name === "security-service") {
      const { state, error, infected, rules } = data as { state: string; error: string | null; infected: number; rules: { error: string | null } };
      if (state === "off") return row("unknown", "Inspection is off");
      if (state === "starting") return row("unknown", "Starting");
      if (state === "down") return row("down", "Traffic inspection has stopped. Open Configuration, Security.");
      if (infected) return row("warning", `${infected} ${infected === 1 ? "device" : "devices"} contacted a harmful address in the last hour. Open Configuration, Security.`);
      const issue = ruleProblem(data, now);
      if (issue) return row("warning", ruleAdvice[issue] + " Review updates in Configuration, Security.");
      if (error || rules.error) return row("warning", "Rules could not be updated. Open Configuration, Security.");
    }
    if (e.name === "device-status") {
      // Stopped services, the firewall and inspection already raise their own alerts.
      const own = (parsed.data as { problems: { id: string; level: string; what: string }[] }).problems.filter(p => /^(port:|heat:|internet$|disk$|memory$)/.test(p.id));
      if (own.length) return row(own.some(p => p.level !== "attention") ? "down" : "warning",
        own.slice(0, 3).map(p => p.what + ".").join(" ") + (own.length > 3 ? ` ${own.length - 3} more.` : "") + " Open Configuration, Device and ports.");
    }
    if (e.name === "device-manager") {
      const { equipment, air } = parsed.data as { equipment?: z.infer<typeof equipmentHealth>; air?: z.infer<typeof airHealth> };
      const warning = [equipmentWarning(equipment), airWarning(air)].filter(Boolean).join(" ");
      const overdue = (parsed.data as { overdueStops?: number }).overdueStops;
      if (overdue) return row("warning", [warning, overdue + " Cast stop(s) unconfirmed after checkout. Open Casting, Quality and tests."].filter(Boolean).join(" "));
      if (warning) return row("warning", warning);
    }
    if (e.name === "guest-check") {
      const last = (parsed.data as { report: { last: { read: boolean; networks: { state: string; checks: { id: string; ok: boolean | null }[] }[] } | null } | null }).report?.last;
      if (!last?.read) return row("unknown", "Status unavailable");
      // Older appliances could call an incomplete DNS or WAN check a pass.
      const bad = last.networks.filter(n => n.state === "failed" || n.checks.some(c => c.ok === false));
      const passed = last.networks.filter(n => n.state === "ok" && n.checks.length && n.checks.every(c => c.ok === true));
      const total = last.networks.length;
      if (!last.networks.length) return row("unknown", "No guest network is set up");
      const why = [...new Set(bad.flatMap(n => n.checks.filter(c => c.ok === false).map(c => c.id)))];
      if (bad.length) return row(why.length && why.every(id => id === "space") ? "warning" : "down",
        `${bad.length} of ${total} guest networks failed a test: ${why.map(id => GUEST_TESTS[id] ?? "another test").join(", ")}. Open Network, Guest test.`);
      if (passed.length < total) {
        const detail = passed.length ? `${passed.length} of ${total} guest networks verified` : NOT_TESTED;
        return { ...row("warning", detail + ". Open Network, Guest test."), incomplete: true };
      }
      return row("up", `All checks passed on ${total} guest ${total === 1 ? "network" : "networks"}`);
    }
    if (e.name === "headend-service") {
      // Counts only: names and addresses stay on the headend page.
      const { engine, sending, inputs, services } = parsed.data as { engine: string | null; sending: boolean; inputs: { state: string }[]; services: { state: string; on: string }[] };
      const used = inputs.filter(i => i.state !== "off");
      if (!used.length) return row("unknown", "No TV signals are set up");
      if (!engine) return row("down", "The TV receiver program is missing. Reinstall the appliance release.");
      if (services.length && !sending) return row("down", "The port to the TVs is down, so no channels are being sent.");
      const lost = used.filter(i => i.state !== "ok" && i.state !== "starting").length, off = services.filter(s => s.state !== "ok").length, spare = services.filter(s => s.state === "ok" && s.on === "backup").length;
      const parts = [lost && `${lost} of ${used.length} ${used.length === 1 ? "signal has" : "signals have"} no picture.`, off && `${off} ${off === 1 ? "channel is" : "channels are"} off air.`, spare && `${spare} ${spare === 1 ? "channel is" : "channels are"} on a backup signal.`].filter(Boolean);
      if (parts.length) return row(off && off === services.length ? "down" : "warning", parts.join(" ") + " Open TV and IPTV, Headend.");
    }
    if (e.name === "iptv-hls") {
      // The channel list is internal. Report counts only, never multicast URLs.
      const { channels = [], encoderReason } = parsed.data as z.infer<typeof streaming>;
      const failed = channels.filter(c => c.state === "failed").length;
      // The runner's index is relative to the ranked start order. A backup
      // can start first, and a later switch can return to the primary.
      const configured = new Map((await lineup).map(c => [c.id, c]));
      const switched = channels.filter(c => {
        if (c.state === "failed") return false;
        const station = c.id && configured.get(c.id);
        if (station && c.source) {
          if (c.source === station.source) return false;
          if (c.source === station.backupSource) return true;
        }
        return c.failover;
      }).length;
      const details = [];
      if (failed) details.push(`${failed} ${failed === 1 ? "stream has" : "streams have"} no playable source.`);
      if (switched) details.push(`${switched} ${switched === 1 ? "stream is" : "streams are"} using an alternate feed.`);
      if (failed || switched) details.push("Check IPTV channel diagnostics.");
      if (encoderReason?.startsWith("The hardware encoder failed")) details.push("Hardware encoder failed. Using software.");
      if (details.length) return row(failed > 0 && failed === channels.length ? "down" : "warning", details.join(" "));
    }
    return row("up", "Responding");
  } catch { return fault("No valid response within three seconds"); }
  finally { if (agent) await agent.destroy(); }
}

type Channel = { id: string; number: number; source: string; backupSource: string | null };
export function channelChecks(channels: Channel[], health: ChannelHealth, readings = new Map<string,string>()): CheckResult & { feeds: FeedCounts } {
  const conditions: Condition[] = [], skipped: string[] = [];
  const stale = health.probeStale() || health.interfaceFound?.() === false;
  const feeds = { primary: 0, standbyLost: 0, backup: 0, down: 0, unchecked: 0 };
  for (const c of channels) {
    const { primary, backup } = health.view(c);
    const key = "signal:" + c.id + ":";
    const unverifiedBackup = !!c.backupSource && (!backup || backup.status === "unchecked");
    if (stale || primary.status === "unchecked" || (primary.status === "unhealthy" && unverifiedBackup)) {
      skipped.push(key);
      feeds.unchecked++;
      continue;
    }
    const reading = String(primary.checkedAt);
    for (const suffix of ["down","backup"]) readings.set(key + suffix, reading);
    // Track standby readiness independently. A repeated check of the primary
    // must never confirm a standby fault or count towards its recovery.
    if (unverifiedBackup) {
      skipped.push(key + "standby");
      feeds.unchecked++;
    } else if (c.backupSource && backup) {
      const standbyReading = String(backup.checkedAt);
      readings.set(key + "standby", standbyReading);
      if (primary.status === "healthy" && backup.status === "unhealthy") {
        feeds.standbyLost++;
        conditions.push({ key: key + "standby", kind: "iptv", severity: "warning",
          title: "Channel " + c.number + " has lost its backup",
          detail: "The primary feed is healthy. Restore the alternate feed before a switchover.",
          page: "iptv", reading: standbyReading });
      }
    }
    if (primary.status === "healthy") {
      if (!unverifiedBackup && (!c.backupSource || backup?.status === "healthy")) feeds.primary++;
      continue;
    }
    const alternate = backup?.status === "healthy";
    feeds[alternate ? "backup" : "down"]++;
    conditions.push({ key: key + (alternate ? "backup" : "down"), kind: "iptv", severity: alternate ? "warning" : "critical",
      title: "Channel " + c.number + (alternate ? " needs its backup" : " has no healthy feed"),
      detail: alternate ? "Check the primary feed. The backup is available." : "Check the headend and IPTV network.",
      page: "iptv", reading });
  }
  const missing = feeds.unchecked;
  if (channels.length && (stale || missing > 0)) conditions.push({
    key: "coverage:iptv", kind: "iptv", severity: "warning", title: "IPTV signal checks incomplete",
    detail: missing + " of " + channels.length + " channels have incomplete signal checks. Check the probe and headend interface.", page: "iptv",
  });
  return { conditions, skipped, readings, feeds };
}

const MIN = 60_000;
/**
 * Guests switch TVs off, so only a sudden drop counts: at least 5 TVs, and at least half of those that were on,
 * silent for 3 minutes after being seen within the last 10. `since` is when an open alert began: it keeps counting
 * the TVs that stopped then, until most are back. Returns how many stopped, or 0.
 */
export function tvDrop(seen: Date[], now: number, since = now): number {
  const on = seen.filter(t => t.valueOf() >= since - 30 * MIN);
  const stopped = on.filter(t => t.valueOf() >= since - 10 * MIN && t.valueOf() < now - 3 * MIN).length;
  return stopped >= 5 && stopped * 2 >= on.length ? stopped : 0;
}

export async function collect(db: PrismaClient, health: ChannelHealth, endpoints: Endpoint[], now: number, uptime = process.uptime()): Promise<Snapshot> {
  const required = process.env.CASTING_MONITOR_REQUIRED === "1";
  const observations = new Map<string,string>();
  // Materialise the Prisma promise once for both streaming and signal checks.
  const lineup = Promise.resolve(db.iptvChannel.findMany({ where: { isActive: true }, select: { id:true, number:true, source:true, backupSource:true } }));
  const poll:Poll = { required, now, observations, lineup };
  const [host, services, channels, quiet, paired, unseen, tvs, tvAlert, backups, security] = await Promise.all([
    required ? hostReport(now) : null, Promise.all(endpoints.map(e => inspect(e, poll))), lineup,
    db.roomTablet.count({ where: { tokenHash: { not: null }, room: { isActive: true }, lastSeen: { lt: new Date(now - 300000) } } }),
    db.roomTablet.count({ where: { tokenHash: { not: null }, room: { isActive: true } } }),
    db.roomTablet.count({ where: { tokenHash: { not: null }, room: { isActive: true }, lastSeen: null } }),
    db.roomTv.findMany({ where: { tokenHash: { not: null }, room: { isActive: true } }, select: { lastSeen: true, resetId: true, resetRequestedAt: true } }),
    db.alert.findFirst({ where: { key: "service:room-tvs", clearedAt: null }, select: { openedAt: true } }),
    readStatus(process.env.CASTING_BACKUP_STATUS_PATH ?? "/run/casting-backup-status/status.json", now),
    securitySample(db, now),
  ]);
  const signal = channelChecks(channels, health, observations);
  const { conditions, skipped } = signal;
  if (poll.cable) {
    conditions.push(...poll.cable.conditions);
    skipped.push(...poll.cable.skipped);
    for(const [key,value] of poll.cable.readings??[]) observations.set(key,value);
  } else skipped.push("cable:");
  const activity = securityFindings(security);
  conditions.push(...activity.conditions);
  skipped.push(...activity.skipped);
  if (host) {
    const delivery = webhookReading(host.webhook);
    if (delivery) services.push(delivery);
    signal.readings!.set("service:staff-webhook", String(host.at));
    for (const [id, name] of Object.entries(labels)) {
      const entry = host.services[id];
      if (!entry) continue;
      const direct = services.find(r => r.id === id);
      if (!direct) {
        services.push({ id, name, state: entry.ok ? "up" : "down", detail: entry.ok ? "Responding" : "Failed appliance check" });
        signal.readings!.set("service:" + id, String(host.at));
      } else if (!entry.ok && direct.state !== "down") {
        direct.state = "down"; direct.detail = "Failed appliance check";
      }
      if (!entry.ok && entry.attempts.length >= 2) services.find(r => r.id === id)!.detail = "Recovery limit reached. Inspect service logs.";
    }
  } else if (required) {
    skipped.push("service:staff-webhook");
    services.push({ id: "watchdog", name: "Service watchdog", state: "down", detail: "Missing or stale report. Check casting-monitor.timer." });
    for (const id of Object.keys(labels)) if (!services.some(r => r.id === id)) skipped.push("service:" + id);
  }
  services.push({ id: "tablets", name: "Room iPads", state: !paired ? "unknown" : quiet ? "warning" : unseen ? "unknown" : "up",
    detail: !paired ? "No paired iPads" : quiet ? quiet + " of " + paired + " silent for over five minutes" : unseen ? unseen + " paired without a check-in" : paired + " paired, none overdue" });
  // After a restart every TV looks silent until it has had time to check in again.
  const settling = uptime < 180;
  const awaiting = tvs.filter(tv => tv.resetId && tv.resetRequestedAt && now - tv.resetRequestedAt.getTime() >= 2 * MIN);
  if (awaiting.length) {
    // Escalate only when a subsequent stay is at risk. A vacant room's
    // powered-off TV alone should not page the on-call team.
    const inUse = await db.roomTv.count({ where: {
      resetId: { not: null }, resetRequestedAt: { lte: new Date(now - 2 * MIN) }, tokenHash: { not: null },
      room: { isActive: true, AND: [
        { OR: [{ reservationId: { not: null } }, { guestDisplayName: { not: null } }] },
        { OR: [{ guestDeparture: null }, { guestDeparture: { gt: new Date(now) } }] },
      ] },
    } });
    conditions.push({
      key: "turnover:tv", kind: "service", severity: inUse ? "critical" : "warning", page: "tv-resets",
      title: inUse ? "Occupied room awaiting TV reset" : "TV checkout confirmation overdue",
      detail: awaiting.length + " overdue TV resets, " + inUse + " in occupied rooms. Open Casting, Quality and tests. Verify the screens with hotel staff.",
    });
  }
  const noTvReadings = tvs.length > 0 && !tvs.some(tv => tv.lastSeen && tv.lastSeen.getTime() >= now - 30 * MIN);
  if (settling) skipped.push("service:room-tvs");
  if (unseen && !quiet) skipped.push("service:tablets");
  const dropped = settling ? 0 : tvDrop(tvs.flatMap(t => t.lastSeen ?? []), now, tvAlert?.openedAt.valueOf());
  if (!settling && noTvReadings && !dropped) skipped.push("service:room-tvs");
  services.push({ id: "room-tvs", name: "Room TVs", state: !tvs.length || settling ? "unknown" : dropped ? "down" : noTvReadings ? "unknown" : "up",
    detail: !tvs.length ? "No paired TVs" : settling ? "Waiting for TVs to check in"
      : dropped ? dropped + " TVs stopped at the same time. Check the TV network and switches." : noTvReadings ? "No TV check-ins in the last 30 minutes" : tvs.length + " paired, no sudden drop" });
  services.push({ id: "backup", name: "Appliance backup",
    state: !backups.available ? required ? "warning" : "unknown" : !backups.configured ? "unknown" : backups.alerts.length ? "down" : "up",
    detail: !backups.available ? "Status unavailable" : !backups.configured ? "Not configured" : backups.alerts.length ? "Backup failed or overdue" : "On schedule" });
  for (const s of services) {
    const key = "service:" + s.id;
    if (s.id === "guest-check" && s.incomplete) {
      // Missing evidence cannot close or downgrade a confirmed outage.
      skipped.push(key);
      conditions.push({ key: "coverage:guest", kind: "service", severity: "warning", page: "guest-test",
        title: "Guest network checks incomplete", detail: s.detail });
      continue;
    }
    if (s.state === "unknown") {
      if (s.id === "guest-check" && s.detail === "Status unavailable") skipped.push("coverage:guest");
      if (s.detail === "No local service connected" || s.detail === "Status unavailable" || s.detail === "Starting") skipped.push(key);
      else if (s.id === "network-config-service") {
        skipped.push(key);
        conditions.push({key:"coverage:wan", kind:"service", severity:"warning", page:"system-status",
          title:"WAN health unverified", detail:s.detail});
      }
      continue;
    }
    if (s.state === "up") continue;
    conditions.push({ key, kind: "service", severity: s.state === "warning" ? "warning" : "critical",
      title: s.name + (/s$/i.test(s.name) ? " need" : " needs") + " attention", detail: s.detail, page: s.id === "guest-check" ? "guest-test" : "system-status", reading: signal.readings?.get(key) });
  }
  // Reuse the established fleet service signal. Keep the separate local
  // checkout incident so that a failed reset never hides a broader TV outage.
  const roomTvs = services.find(s => s.id === "room-tvs");
  if (awaiting.length && roomTvs && roomTvs.state !== "down") {
    roomTvs.state = "warning";
    roomTvs.detail = awaiting.length + " overdue checkout confirmations. Open Casting, Quality and tests.";
  }
  const feedProblems = conditions.filter(c => c.kind === "iptv").sort((a,b) => Number(b.severity === "critical") - Number(a.severity === "critical"));
  services.push({ id: "feeds", name: "TV and radio feeds",
    state: !channels.length ? "unknown" : feedProblems.some(c => c.severity === "critical") ? "down" : feedProblems.length ? "warning" : "up",
    detail: !channels.length ? "No published channels" : feedProblems.length ? feedProblems[0].detail : channels.length + " channels checked" });
  return { ...signal, services, cableImpact:poll.cable?.impact, resources:host?.resources, hostAt:host?.at, recovery: !required ? "observe" : !host ? "unavailable" : host.maintenance ? "paused" : "active",
    events: [...(poll.cable?.events ?? []), ...(host?.events ?? []).filter(e => Object.hasOwn(labels, e.name))
      .map(e => ({ ...e, name: labels[e.name] }))].sort((a,b)=>b.at-a.at).slice(0,100) };
}
