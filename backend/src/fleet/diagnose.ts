import { ruleAdvice } from "../alerts/inspection.js";
import type { Gateway } from "./gateway.js";
import { reportLifetime } from "./guest-policy.js";

export type Row = { id: string; name: string; region: string; simulated: boolean; received: Date | null; gateway: Gateway | null };

/**
 * The only advice the hub gives. The assistant may put these in order, and can't add steps of its own.
 * Wording never names a hotel, so the same text can be shown and sent.
 */
export const PLAYBOOK = {
  "program": ["A suspicious program is running", "Unplug the internet cable. Don’t restart, so the evidence stays.", "Call support, then review who had access."],
  "firewall": ["The firewall is not the one this platform installed", "Unplug the internet cable and call support.", "Compare the change history with approved work before restoring anything."],
  "files": ["System files changed", "Ask who worked on this device.", "If nobody did, treat it as a possible break-in and call support."],
  "infected": ["An infected device is on the network", "Open Security in the hotel’s console and isolate the device.", "If it belongs to a guest, ask the front desk to talk to them."],
  "port-lost": ["A cable lost its connection", "Check the cable at both ends and that the other device has power.", "Try another cable, then another port on the switch."],
  "port-bad": ["A cable or switch port is faulty", "Replace the cable with Cat 5e or better.", "Set the switch port to automatic speed, then try another switch port."],
  "port-weak": ["Weak light in a fibre cable", "Clean the fibre ends.", "Replace the fibre cable, then the module."],
  "internet-down": ["The internet doesn’t answer", "Restart the provider’s modem.", "Run Test the internet on the hotel’s Device and ports page to see which step fails.", "Call the provider with the time it started."],
  "names-down": ["Website names don’t work", "Check the DNS servers under Management → DNS.", "Try another provider’s DNS server."],
  "backup-line": ["The hotel runs on its backup internet", "Restart the modem of the line that failed.", "Call that line’s provider. The backup has no backup now."],
  "internet-unstable": ["The internet keeps dropping", "Look at the 24-hour chart for a pattern, such as evenings only.", "Send the provider the times and the share of failed checks."],
  "internet-slow": ["The internet answers slower than usual", "Compare port 1 traffic with the speed the hotel pays for.", "Check guest speed limits, then ask the provider about congestion."],
  "service": ["A service has stopped", "Wait ten minutes. It restarts by itself.", "If it stays, restart the device at a quiet time and call support."],
  "heat": ["The device is too hot", "Check that the fans turn and the vents are clear.", "Cool the room."],
  "disk": ["Storage is nearly full", "Delete unused videos in the media library.", "Call support if it fills again."],
  "memory": ["Memory is nearly full", "Restart the device at a quiet time.", "Call support if it returns."],
  "relay-down": ["Encrypted relay unavailable", "Check both relays in the network map.", "Verify the return route with the provider before changing guest rules."],
  "relay-risk": ["Check encrypted relay redundancy", "Open the network map and inspect each relay path.", "Check the continuity service and confirm that both relays can forward traffic."],
  "wan-check": ["WAN status needs verification", "Check the gateway sampler, assigned ports and route changes.", "Compare each provider’s live probes with an independent guest network check."],
  "rule-check": ["Threat rules need attention", "Open Security and verify the last successful update and appliance clock.", "Check update connectivity, then confirm the rules loaded."],
  "inspection": ["Traffic inspection has stopped", "Open Security in the hotel’s console and read the error.", "Turn the check off and on again."],
  "pair": ["The spare device can’t take over", "Open Network → Spare device in the hotel’s console. It names the reason.", "Check the cable between the two devices, and that both have power."],
  "silent": ["The hotel stopped reporting", "Call the hotel. Ask what colour the status light is and whether guests have internet.", "Light off: check the power. Red with 2 flashes: restart the provider’s modem.", "Light green: check the reporting key and the hub’s address."],
} as const satisfies Record<string, readonly [title: string, ...checks: string[]]>;
export type Key = keyof typeof PLAYBOOK;
export type Finding = { id: string; key: Key; level: "urgent" | "soon"; title: string; because: string[]; checks: string[]; port?: string; service?: string; explainedBy?: string };
export type Diagnosis = { state: Gateway["light"] | "silent"; findings: Finding[] };

const URGENT: Key[] = ["relay-down", "program", "firewall", "silent", "port-lost", "internet-down", "names-down", "service"];
const NETWORK: Key[] = ["internet-down", "names-down", "backup-line", "internet-unstable", "internet-slow", "service"];
const ORDER = Object.keys(PLAYBOOK) as Key[];
const ROLE: Record<string, string> = { WAN: "internet", HOTSPOT: "guest Wi-Fi", VLAN_TRUNK: "shared networks (VLANs)", CORPORATE: "staff network", IPTV: "TV headend", PMS: "booking system", LAN: "private network", MGMT: "management", PAIR: "spare device", SPARE: "not used" };
const SERVICE: Record<string, string> = { "casting-proxy": "Casting", "portal-service": "Guest Wi-Fi sign-in", "iptv-hls": "TV streaming", backend: "The main application", "tv-landing": "The TV home screen",
  dnsmasq: "Guest addresses and names", nftables: "The firewall", "systemd-networkd": "The network", "network-config-service": "Network settings", "device-manager": "TV control",
  cms: "The staff console", "pms-service": "The booking system link", "iptv-probe": "TV signal checks", "security-service": "Traffic security", "guest-check": "A guest network" };
const HOUR = 3_600_000;
const ago = (ms: number) => { const m = Math.max(1, Math.round(ms / 60_000)); return m < 120 ? `${m} minute${m === 1 ? "" : "s"}` : m < 2880 ? `${Math.round(m / 60)} hours` : `${Math.round(m / 1440)} days`; };
const sum = (rows: Gateway["hours"], key: "checks" | "failed") => rows.reduce((n, r) => n + r[key], 0);
const average = (rows: Gateway["hours"]) => { const known = rows.filter((r) => r.ms !== null); return known.length ? known.reduce((n, r) => n + r.ms!, 0) / known.length : null; };
const failing = (g: Gateway, until: number) => { const last = g.hours.filter((h) => h.at > until - 3 * HOUR); const checks = sum(last, "checks"); return checks >= 20 ? Math.round((100 * sum(last, "failed")) / checks) : null; };

export function diagnose(row: Row, now: number): Diagnosis {
  if (!row.received) return { state: "unknown", findings: [] };
  const found: Omit<Finding, "id">[] = [];
  const add = (key: Key, because: string[], more: Partial<Finding> = {}) => {
    const [title, ...checks] = PLAYBOOK[key];
    found.push({ key, level: URGENT.includes(key) ? "urgent" : "soon", title, because, checks, ...more });
  };
  const finish = (state: Diagnosis["state"]): Diagnosis => {
    found.sort((a, b) => Number(a.level === "soon") - Number(b.level === "soon") || ORDER.indexOf(a.key) - ORDER.indexOf(b.key));
    const findings: Finding[] = found.map((f, i) => ({ id: "f" + (i + 1), ...f }));
    // One broken thing often shows as several. Point the results at their cause.
    const cable = findings.find((f) => f.key === "port-lost" && row.gateway?.ports.some((p) => p.id === f.port && p.role === "WAN"));
    const starved = findings.find((f) => f.key === "memory" || f.key === "disk" || f.key === "heat");
    for (const f of findings) {
      if (cable && ["internet-down", "names-down", "backup-line", "internet-unstable"].includes(f.key)) f.explainedBy = cable.id;
      if (starved && f.key === "service") f.explainedBy = starved.id;
    }
    return { state: findings.length && ["healthy", "working", "locate"].includes(state) ? "attention" : state, findings };
  };

  const g = row.gateway, silence = now - row.received.getTime();
  if (silence > reportLifetime) {
    const because = [`No report for ${ago(silence)}.`];
    const share = g && failing(g, row.received.getTime());
    if (share && share >= 5) because.push(`Before that, the internet was failing ${share}% of checks, so the line is the first suspect.`);
    else if (g?.heat.some((h) => h.celsius >= h.limit - 5)) because.push("Before that, the device was too hot.");
    else if (g) because.push("Its last report showed a working internet line, so power, the modem and the cable are the first suspects.");
    add("silent", because);
    return finish("silent");
  }
  if (!g || now - g.at > reportLifetime) return { state: "unknown", findings: [] };

  for (const p of g.problems) {
    const [kind, part] = p.id.split(":") as [string, string?];
    if (kind === "port") {
      const socket = g.ports.find((s) => s.id === part);
      const key = !socket?.cause || socket.cause === "lost" ? "port-lost" : socket.cause === "weak" ? "port-weak" : "port-bad";
      const what = { lost: "has no link", drops: "keeps losing its link", damaged: "receives damaged data", slow: "runs slower than it should", weak: "receives weak light" }[socket?.cause ?? "lost"];
      add(key, [`Port ${part!.replace("port", "")} (${ROLE[socket?.role ?? ""] ?? "unknown use"}) ${what}.`], { port: part });
    } else if (kind === "service") add("service", [`${SERVICE[part!]} failed two checks in a row.`], { service: part });
    else if (kind === "heat") { const h = g.heat.find((x) => x.name === part); add("heat", [h ? `${h.name} at ${h.celsius} °C, limit ${h.limit} °C.` : `${part} is too hot.`]); }
    else if (kind === "internet") add(g.internet === "names" ? "names-down" : "internet-down", [g.internet === "names" ? "Addresses on the internet answer, but website names don’t." : "Two unrelated internet addresses stopped answering."]);
    else if (kind === "infected") add("infected", [`${g.inspection?.infected ?? "At least one"} infected in the last hour.`]);
    else add(kind as Key, ["The device reported it in its last check."]);
  }
  const has = (key: Key) => found.some((f) => f.key === key);
  if (g.ruleCheck) add("rule-check", [ruleAdvice[g.ruleCheck]]);
  if (g.relayCheck === "offline") add("relay-down", ["No relay confirms the return path for protected networks."]);
  else if (g.relayCheck) add("relay-risk", [g.relayCheck === "stale" ? "Relay readings are missing or stale." : "At least one standby path stopped responding."]);
  if (g.wanCheck) add("wan-check", [{
    stale: "WAN checks are incomplete, unavailable or older than 15 seconds.",
    routing: "The last route change failed.",
    inactive: "No monitored line has an active route.",
    limits: "Active lines are outside their quality limits.",
  }[g.wanCheck]]);
  const spare = g.uplinks.filter((u) => !u.healthy);
  if (!g.wanCheck && spare.length && g.uplinks.some((u) => u.active && u.healthy)) add("backup-line", [`The line on port ${spare.map((u) => u.id.replace("port", "")).join(" and ")} doesn’t answer, or is over its limits.`]);
  if (!has("internet-down") && !has("names-down")) {
    const share = failing(g, now), recent = average(g.hours.filter((h) => h.at > now - 3 * HOUR)), usual = average(g.hours.filter((h) => h.at <= now - 3 * HOUR));
    if (share !== null && share >= 5) add("internet-unstable", [`${share}% of internet checks failed in the last 3 hours.`]);
    else if (recent !== null && usual !== null && recent > Math.max(100, usual * 2.5)) add("internet-slow", [`Answers take ${Math.round(recent)} ms. Earlier today they took ${Math.round(usual)} ms.`]);
  }
  const result = finish(g.light), changed = g.changedAt === null ? -1 : now - g.changedAt;
  if (changed >= 0 && changed < 2 * HOUR)
    for (const f of result.findings) if (NETWORK.includes(f.key) && !f.explainedBy) f.because.push(`Network settings were changed ${ago(changed)} ago. If it began then, undo that change first.`);
  return result;
}

export type Pattern = { key: "hub" | "region" | "release"; title: string; detail: string; hotels: string[]; region?: string; release?: string };
/** Several hotels with the same trouble usually have one cause that no single hotel can show. */
export function patterns(rows: Row[], results: Diagnosis[], now: number): Pattern[] {
  const all = rows.map((row, i) => ({ row, ...results[i] })).filter((r) => r.row.received);
  const silent = all.filter((r) => r.state === "silent");
  const times = silent.map((r) => +r.row.received!);
  if (silent.length >= 3 && silent.length === all.length && Math.max(...times) - Math.min(...times) < 5 * 60_000)
    return [{ key: "hub", title: "Every hotel went silent together", detail: "The hub’s own internet, address or certificate is the first suspect, not the hotels. Guests at the hotels are probably not affected.", hotels: silent.map((r) => r.row.id) }];
  const out: Pattern[] = [];
  const group = <T,>(items: T[], by: (item: T) => string) => { const m = new Map<string, T[]>(); for (const i of items) m.set(by(i), [...(m.get(by(i)) ?? []), i]); return m; };
  for (const [region, hotels] of group(all, (r) => r.row.region)) {
    const hit = hotels.filter((r) => r.state === "silent" || r.findings.some((f) => f.key === "internet-down" && !f.explainedBy));
    if (hit.length >= 2 && hit.length * 2 >= hotels.length)
      out.push({ key: "region", region, title: "Several hotels in one region lost the internet", detail: `${hit.length} of ${hotels.length} hotels. A provider or power fault in the area is more likely than separate faults. Check the provider’s status page first.`, hotels: hit.map((r) => r.row.id) });
  }
  const reporting = all.filter((r) => r.state !== "silent" && r.row.gateway?.release);
  const versions = group(reporting, (r) => r.row.gateway!.release!);
  const seen = group(reporting.flatMap((r) => [...new Set(r.findings.map((f) => f.service ? "service " + f.service : f.key))].map((sign) => ({ r, sign }))), (x) => x.sign);
  for (const hits of seen.values()) {
    const releases = new Set(hits.map((h) => h.r.row.gateway!.release!));
    const [release] = releases, same = versions.get(release)!;
    if (releases.size === 1 && versions.size > 1 && hits.length >= 3 && hits.length * 2 >= same.length)
      out.push({ key: "release", release, title: "Only hotels on one version have this fault", detail: `${hits.length} of ${same.length} hotels on version ${release}, and none on other versions. Pause that update and check what changed.`, hotels: hits.map((h) => h.r.row.id) });
  }
  return out;
}
