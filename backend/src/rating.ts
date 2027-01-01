import { BlockList, isIPv4 } from "node:net";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { policyUse, type LiveHits, type Use } from "./policy-use.js";

export type Policy = { name?: string; off?: boolean; from: string; to: string; protocol: "tcp" | "udp" | "any" | "group"; service?: string; port?: number; portEnd?: number; when?: string; until?: number; sourceList?: string; destinationList?: string; action: "accept" | "drop" };
type Open = { sourceList?: string; name: string; off?: boolean; until?: number; sources?: string[]; tcp?: string[]; udp?: string[] };
export type Plan = { ports: { portId: string; role: string; name?: string; subnet?: string; tags?: { id: number; subnet: string; name?: string; service?: string }[] }[]; rules: Policy[]; forwards?: Open[]; mappings?: Open[]; addressLists?: { name: string; entries: string[]; six?: string[]; hosts?: string[] }[]; zones?: { name: string; networks: string[] }[]; services?: { name: string; tcp?: string[]; udp?: string[]; ping?: boolean }[] };
export type Hits = Record<number, { packets: number }>;
/** What would put it right. Neither ever opens more than is open now. */
export type Fix = { do: "off" } | { do: "remove" } | { do: "limit"; days: number; services: { protocol: "tcp" | "udp"; port: number }[]; other: string[] };
export type Review = { index: number; kind: "hidden" | "repeat" | "broad" | "unused" | "ended"; text: string; fix?: Fix };
/** A month covers monthly jobs. Two weeks show what a network is used for. More services than this are better chosen by a person. */
const UNUSED_DAYS = 30, LEARN_DAYS = 14, FEW = 8;

const wide = (e: string) => e.split("/") as [string, string?];
/** True when every address of `b` is also in `a`. No list means every address. */
function holds(lists: Plan["addressLists"], a?: string, b?: string) {
  if (!a || a === b) return true;
  const find = (name?: string) => lists?.find((l) => l.name === name);
  const outer = find(a)?.entries, inner = find(b)?.entries, named = find(b)?.hosts ?? [];
  if (find(b)?.six?.some((e) => !find(a)?.six?.includes(e))) return false;
  // The addresses behind a name change, so only the same name holds it.
  if (!outer || !inner || !(inner.length + named.length) || !named.every((h) => find(a)?.hosts?.includes(h))) return false;
  return inner.every((e) => {
    const [ip, bits = "32"] = wide(e);
    // One entry has to hold it whole. Two halves that add up are left alone, so nothing is called hidden by mistake.
    return isIPv4(ip) && outer.some((o) => { const [net, size = "32"] = wide(o); if (!isIPv4(net) || Number(size) > Number(bits)) return false; const list = new BlockList(); list.addSubnet(net, Number(size)); return list.check(ip); });
  });
}

/** The networks one side of a policy stands for. */
export const side = (plan: Pick<Plan, "zones">, id: string) => (id.startsWith("zone:") ? (plan.zones?.find((z) => "zone:" + z.name === id)?.networks ?? []) : [id]);
/** What a policy opens, as ranges for each protocol. Null is everything. */
function services(plan: Pick<Plan, "services">, r: Policy): { protocol: string; from: number; to: number }[] | null {
  if (r.protocol === "any") return null;
  if (r.protocol !== "group") return [{ protocol: r.protocol, from: r.port ?? 1, to: r.portEnd ?? r.port ?? 65535 }];
  const g = plan.services?.find((s) => s.name === r.service), read = (protocol: "tcp" | "udp") => (g?.[protocol] ?? []).map((v) => { const [from, to = from] = v.split("-").map(Number); return { protocol, from, to }; });
  return [...read("tcp"), ...read("udp"), ...(g?.ping ? [{ protocol: "icmp", from: 0, to: 0 }] : [])];
}
/** Finds policies that do nothing, or open more than anyone needs. */
export function reviewPolicies(plan: Pick<Plan, "ports" | "rules" | "addressLists" | "zones" | "services">, hits: Hits | null, uses: (Use | null)[] | null = null, now = Date.now()): Review[] {
  const wans = new Set(plan.ports.filter((p) => p.role === "WAN").map((p) => p.portId)), found: Review[] = [], title = (i: number) => plan.rules[i].name || "policy " + (i + 1);
  const within = (a: string, b: string) => { const outer = side(plan, a), inner = side(plan, b); return inner.length > 0 && inner.every((v) => outer.includes(v)); };
  const serves = (a: Policy, b: Policy) => { const outer = services(plan, a), inner = services(plan, b); return !outer || (!!inner?.length && inner.every((v) => outer.some((o) => o.protocol === v.protocol && o.from <= v.from && o.to >= v.to))); };
  // One that only counts at some hours, or ends, leaves the rest of the time to the next.
  const covers = (a: Policy, b: Policy) => !a.when && !a.until && within(a.from, b.from) && (within(a.to, b.to) || (wans.has(a.to) && wans.has(b.to))) && holds(plan.addressLists, a.sourceList, b.sourceList) && holds(plan.addressLists, a.destinationList, b.destinationList) && serves(a, b);
  plan.rules.forEach((r, index) => {
    if (r.off) return;
    if (r.until && r.until <= now) { found.push({ index, kind: "ended", text: `Ended on ${new Date(r.until).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}. It does nothing any more.`, fix: { do: "remove" } }); return; }
    const use = uses?.[index] ?? null, idle = r.action === "accept" && use && use.idle >= UNUSED_DAYS ? `Nobody has used it for ${use.idle} days.` : null;
    const over = plan.rules.findIndex((a, i) => i < index && !a.off && covers(a, r));
    if (over >= 0) found.push(plan.rules[over].action === r.action ? { index, kind: "repeat", text: `Does nothing. “${title(over)}” already ${r.action === "accept" ? "allows" : "blocks"} this.`, fix: { do: "off" } }
      : { index, kind: "hidden", text: `Never reached. “${title(over)}” decides first.` });
    else if (r.action === "accept" && r.protocol === "any" && !r.sourceList && !r.destinationList && !wans.has(r.to)) {
      const text = "Opens every service between two whole networks. ", few = use && use.watched >= LEARN_DAYS && use.services.length > 0 && use.services.length <= FEW;
      found.push(idle ? { index, kind: "broad", text: text + idle, fix: { do: "off" } }
        : few ? { index, kind: "broad", text, fix: { do: "limit", days: use.watched, services: use.services.map((s) => { const [protocol, port] = s.split("/"); return { protocol: protocol as "tcp" | "udp", port: Number(port) }; }), other: use.other } }
          : { index, kind: "broad", text: text + "Choose the service or the addresses that need it." });
    } else if (idle) found.push({ index, kind: "unused", text: idle, fix: { do: "off" } });
    else if (!uses && hits?.[index] && !hits[index].packets) found.push({ index, kind: "unused", text: "Nothing has matched it since the last change or restart." });
  });
  return found;
}

export interface RatingInput {
  now: number; plan: Plan | null; hits: Hits | null; uses?: (Use | null)[] | null;
  security: { state: string; policy: { threats: string; autoIsolate: boolean; files: Record<string, string[]>; decoys: Record<string, string>; habits?: boolean; tls: { networks: string[] } }; rules: { updated: number | null; error: string | null }; networks: { id: string; mayOpen: boolean }[] } | null;
  firewall: "drop" | "changed" | "unknown"; weakKey: boolean; firstPassword: boolean | null; unknownDevices: number | null;
  users: { role: string; lastLoginAt: Date | null; createdAt: Date }[] | null;
  email: boolean | null; logExport: boolean | null;
  backup: { lastSuccessAt: string | null; failing: boolean; verified: boolean } | null;
}
export type State = "good" | "part" | "bad" | "unknown";
export type Check = { id: string; area: string; name: string; state: State; now: string; fix: string; href: string; weight: number; gain: number };
const DAY = 86_400_000, WORTH: Record<State, number> = { good: 1, part: 0.5, bad: 0, unknown: 0 };
const many = (n: number, one: string, more = one + "s") => `${n.toLocaleString("en")} ${n === 1 ? one : more}`;

/** Scores what protects this hotel. What can't be read is left out of the score and shown as unknown. */
export function rate(i: RatingInput) {
  const s = i.security, p = s?.policy, on = s?.state === "running", checks: Check[] = [];
  const add = (area: string, id: string, weight: number, name: string, href: string, fix: string, [state, now]: [State, string]) => checks.push({ id, area, name, state, now, fix, href, weight, gain: 0 });
  const unread: [State, string] = ["unknown", "Can’t be read right now"], off: [State, string] = ["bad", "Off"];

  let a = "Internet traffic";
  add(a, "threats", 12, "Threat protection", "/security/threats", s?.state === "down" ? "Open Threat protection to see why it stopped. The server tries to start it again every ten minutes." : "Turn on threat protection and choose Block.", !s ? unread : s.state === "off" || p!.threats === "off" ? off : s.state === "starting" ? ["unknown", "Starting"] : !on ? ["bad", "Not running"] : p!.threats === "block" ? ["good", "Blocking harmful traffic"] : ["part", "Reporting only, nothing is stopped"]);
  add(a, "rules", 5, "Threat signatures", "/security/threats", "Update the signatures, and check that this server can reach the internet.", !s ? unread : s.state === "off" ? off : !s.rules.updated ? ["bad", "Never updated"] : i.now - s.rules.updated > 7 * DAY ? ["bad", `Last updated ${many(Math.floor((i.now - s.rules.updated) / DAY), "day")} ago`] : s.rules.error ? ["part", "The last update failed"] : ["good", "Updated in the last week"]);
  add(a, "isolate", 4, "Cut off infected devices", "/security/threats", "Let the gateway isolate a device that contacts malware.", !s ? unread : p!.autoIsolate && on ? ["good", "Automatic, for one hour"] : ["bad", "Someone has to do it by hand"]);
  const own = s?.networks.filter((n) => n.mayOpen) ?? [], read = own.filter((n) => p!.tls.networks.includes(n.id)).length;
  add(a, "ssl", 5, "SSL inspection on hotel networks", "/security/ssl", "Open encrypted connections on staff networks, after installing the certificate on hotel devices.", !s ? unread : !own.length ? ["unknown", "No hotel network to inspect"] : read === own.length ? ["good", "Every hotel network"] : read ? ["part", `${read} of ${many(own.length, "hotel network")}`] : off);
  add(a, "files", 3, "Risky downloads", "/security/files", "Block programs and scripts from being downloaded.", !s ? unread : Object.values(p!.files).some((l) => l.length) ? ["good", "Some file types are blocked"] : ["bad", "Every file type is allowed"]);
  add(a, "decoys", 2, "Decoy addresses", "/security/boundaries", "Add an unused address to a network. Whatever calls it is looking around.", !s ? unread : Object.keys(p!.decoys).length ? ["good", `On ${many(Object.keys(p!.decoys).length, "network")}`] : off);

  add(a, "habits", 3, "Device behaviour", "/security/behaviour", "Let the gateway learn what hotel devices usually do, so it can report what doesn’t fit.", !s ? unread : p!.habits ? ["good", "Learning and watching"] : off);

  a = "Firewall";
  const inward = i.plan ? [...(i.plan.forwards ?? []), ...(i.plan.mappings ?? []).filter((m) => m.tcp || m.udp)].filter((f) => !f.off && !(f.until && f.until <= i.now)) : [], open = inward.filter((f) => !f.sources?.length && !i.plan?.addressLists?.some((l) => l.name === f.sourceList && (l.entries.length || l.hosts?.length))), guarded = on && p!.threats === "block";
  add(a, "open", 9, "Open from the internet", "/security/nat", "Limit each port forward to the addresses that need it, or use the VPN instead.", !i.plan ? unread : !inward.length ? ["good", "Nothing"] : !open.length ? ["good", "Only for addresses you chose"] : [guarded ? "part" : "bad", `${many(open.length, "service")} open to anyone${guarded ? ", with threats blocked" : ""}`]);
  add(a, "firewall", 9, "This server’s own firewall", "/security/attacks", "Restore the firewall by restarting the server. Ask who changed it.", i.firewall === "unknown" ? ["unknown", "Not measured on this server"] : i.firewall === "drop" ? ["good", "Blocks everything that isn’t needed"] : ["bad", "Changed by something else"]);
  const review = i.plan ? reviewPolicies(i.plan, i.hits, i.uses, i.now) : [], of = (...k: Review["kind"][]) => review.filter((r) => k.includes(r.kind)).length;
  add(a, "broad", 6, "Policies that open too much", "/security/policies", "Choose a service or addresses for each wide policy.", !i.plan ? unread : of("broad") ? ["part", many(of("broad"), "policy", "policies")] : ["good", "None"]);
  add(a, "hidden", 3, "Policies that do nothing", "/security/policies", "Move the ones an earlier policy decides for, and switch off the ones nobody uses.", !i.plan ? unread : of("hidden") ? ["bad", `${many(of("hidden"), "policy is", "policies are")} never reached`] : of("repeat") ? ["part", `${many(of("repeat"), "policy repeats", "policies repeat")} an earlier one`] : review.some((r) => r.kind === "unused" && r.fix) ? ["part", `${many(review.filter((r) => r.kind === "unused" && r.fix).length, "policy hasn’t", "policies haven’t")} been used for a month`] : ["good", "None"]);

  a = "Devices and staff";
  add(a, "devices", 6, "Devices nobody recognises", "/network/connected", "Name the ones that belong to the hotel and cut off the rest.", i.unknownDevices === null ? unread : !i.unknownDevices ? ["good", "None on hotel networks"] : [i.unknownDevices > 5 ? "bad" : "part", `${many(i.unknownDevices, "device")} on hotel networks`]);
  add(a, "key", 9, "Sign-in key", "/security/attacks", "Set a new random JWT_SECRET of at least 32 characters on the server.", i.weakKey ? ["bad", "Missing or too short"] : ["good", "Strong"]);
  add(a, "password", 9, "First password", "/system/users", "Change the first administrator’s password. Every system made from the same image has it.", i.firstPassword === null ? unread : i.firstPassword ? ["bad", "Still the one the system came with"] : ["good", "Changed"]);
  const admins = i.users?.filter((u) => u.role === "ADMINISTRATOR").length ?? 0, idle = i.users?.filter((u) => i.now - +(u.lastLoginAt ?? u.createdAt) > 90 * DAY).length ?? 0;
  add(a, "admins", 3, "Administrators", "/system/users", "Give people the smallest role that does their job.", !i.users ? unread : admins > 6 ? ["bad", many(admins, "person", "people")] : admins > 3 ? ["part", many(admins, "person", "people")] : ["good", many(admins, "person", "people")]);
  add(a, "accounts", 4, "Accounts nobody uses", "/system/users", "Switch off accounts that haven’t signed in for 90 days.", !i.users ? unread : idle ? [idle > 5 ? "bad" : "part", `${many(idle, "account")} not used for 90 days`] : ["good", "None"]);

  a = "When something goes wrong";
  const b = i.backup, age = b?.lastSuccessAt ? i.now - Date.parse(b.lastSuccessAt) : null;
  add(a, "backup", 8, "Backups", "/system/backups", "Run a backup now and check why the last one failed.", !b ? unread : age === null ? ["bad", "None has finished"] : b.failing || age > 2 * DAY ? ["bad", `Last good one ${age < DAY ? "today" : many(Math.floor(age / DAY), "day") + " ago"}`] : ["good", "Finished in the last two days"]);
  add(a, "restore", 3, "Backup checked", "/system/backups", "Check a backup, so you know it can be restored.", !b ? unread : b.verified ? ["good", "One was checked in the last 30 days"] : ["bad", "Not in the last 30 days"]);
  add(a, "email", 5, "Someone is told", "/system/alerts", "Add a mail server and the people who should hear about faults.", i.email === null ? unread : i.email ? ["good", "Alerts go out by email"] : ["bad", "Nobody gets alert email"]);
  add(a, "logs", 2, "Copy of the security log", "/security/logs", "Send events to a central log system, so an intruder can’t erase them.", i.logExport === null ? unread : i.logExport ? ["good", "Sent as it happens"] : ["bad", "Kept on this server only"]);

  const all = checks.reduce((n, c) => n + c.weight, 0), known = checks.filter((c) => c.state !== "unknown"), total = known.reduce((n, c) => n + c.weight, 0);
  for (const c of known) c.gain = Math.round(((1 - WORTH[c.state]) * c.weight / total) * 100);
  // Judged on less than half, a number would only mislead.
  const score = total < all / 2 ? null : Math.round((known.reduce((n, c) => n + WORTH[c.state] * c.weight, 0) / total) * 100);
  return { score, grade: score === null ? null : score >= 90 ? "A" : score >= 75 ? "B" : score >= 60 ? "C" : score >= 40 ? "D" : "E", unknown: checks.length - known.length, checks,
    fix: known.filter((c) => c.state !== "good").sort((x, y) => (1 - WORTH[y.state]) * y.weight - (1 - WORTH[x.state]) * x.weight), policies: review };
}
export type Rating = ReturnType<typeof rate>;

export const planShape = z.looseObject({ config: z.looseObject({ ports: z.array(z.looseObject({ portId: z.string(), role: z.string() })), rules: z.array(z.looseObject({})).default([]) }) });
export const neighbours = z.object({ neighbours: z.array(z.object({ mac: z.string(), port: z.string(), address: z.string() })) });
const securityShape = z.looseObject({ state: z.string(), networks: z.array(z.looseObject({ id: z.string(), mayOpen: z.boolean() })), rules: z.looseObject({ updated: z.number().nullable(), error: z.string().nullable() }),
  policy: z.looseObject({ threats: z.string(), autoIsolate: z.boolean(), files: z.record(z.string(), z.array(z.string())).default({}), decoys: z.record(z.string(), z.string()).default({}), tls: z.looseObject({ networks: z.array(z.string()) }) }) });

export interface RatingSources {
  gateway: (path?: string) => Promise<unknown>; security: () => Promise<unknown>; devices: () => Promise<{ mac?: string }[]>;
  firewall: () => Promise<RatingInput["firewall"]>; weakKey: () => boolean; firstPassword: () => Promise<boolean>; backup: () => Promise<RatingInput["backup"]>;
}
/** Hotel-owned networks that hold a device nobody has named, managed or allowed. */
export async function strangers(db: PrismaClient, plan: Plan, heard: { mac: string; port: string; address: string }[], managed: { mac?: string }[]) {
  const guests = new Set(plan.ports.flatMap((p) => (p.tags ? p.tags.filter((t) => t.service === "GUEST").map((t) => "vlan" + t.id) : p.role === "HOTSPOT" ? [p.portId] : [])));
  const inside = new Set(plan.ports.flatMap((p) => (p.tags ? p.tags.map((t) => "vlan" + t.id) : p.subnet ? [p.portId] : [])));
  const [named, allowed] = await Promise.all([db.knownDevice.findMany({ select: { mac: true } }), db.wifiAllowedDevice.findMany({ select: { mac: true } })]);
  const ours = new Set([...named, ...allowed, ...managed].flatMap((d) => (d.mac ? [d.mac.toLowerCase()] : [])));
  return heard.filter((n) => inside.has(n.port) && !guests.has(n.port) && !ours.has(n.mac.toLowerCase()));
}

export function registerRating(app: FastifyInstance, db: PrismaClient, from: RatingSources, clock = Date.now) {
  let kept: { at: number; rating: Rating } | null = null, busy: Promise<Rating> | null = null;
  const quiet = <T,>(work: Promise<T>): Promise<T | null> => work.catch((error) => { app.log.debug({ error }, "a rating source did not answer"); return null; });
  // The list is read again after the counts, because they belong to its order.
  const use = policyUse(db, async () => {
    const read = async () => planShape.parse(await from.gateway()).config as unknown as Plan, plan = await read(), { policies } = (await from.gateway("/live")) as { policies: LiveHits | null };
    return { plan, hits: JSON.stringify((await read()).rules) === JSON.stringify(plan.rules) ? policies : null };
  }, clock);
  async function measure() {
    const now = clock(), config = (id: string) => db.siteConfig.findUnique({ where: { id } }).then((r) => (r?.payload ?? {}) as Record<string, unknown>);
    const [state, live, heard, security, managed, firewall, users, mail, logs, backup, firstPassword] = await Promise.all([
      quiet(from.gateway().then((v) => planShape.parse(v))), quiet(from.gateway("/live") as Promise<{ policies: Hits | null }>), quiet(from.gateway("/tables").then((v) => neighbours.parse(v).neighbours)),
      quiet(from.security().then((v) => securityShape.parse(v))), quiet(from.devices()), quiet(from.firewall()), quiet(db.user.findMany({ where: { active: true }, select: { role: true, lastLoginAt: true, createdAt: true } })),
      quiet(config("alerts")), quiet(config("log-export")), quiet(from.backup()), quiet(from.firstPassword()),
    ]);
    const plan = state && (state.config as unknown as Plan), unknown = plan && heard && managed ? await quiet(strangers(db, plan, heard, managed)) : null;
    return rate({ now, plan, hits: live?.policies ?? null, uses: plan && (await quiet(use.read(plan))), security: security as RatingInput["security"], firewall: firewall ?? "unknown", weakKey: from.weakKey(), firstPassword, unknownDevices: unknown && new Set(unknown.map((n) => n.mac)).size, users,
      email: mail && !!(mail.host && mail.from && (mail.recipients as string[] | undefined)?.length), logExport: logs && !!(logs.enabled && logs.host), backup });
  }
  const current = async () => {
    if (kept && clock() - kept.at < 20_000) return kept.rating;
    const rating = await (busy ??= measure().finally(() => { busy = null; }));
    kept = { at: clock(), rating };
    return rating;
  };
  app.get("/api/security/rating", { preHandler: requirePermission("network.manage") }, async (_req, reply) => reply.header("Cache-Control", "no-store").send(await current()));
  return { score: async () => (await current()).score, start() { const timer = setInterval(() => void quiet(use.note()), 300_000); timer.unref(); return timer; } };
}
