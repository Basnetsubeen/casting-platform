import type { State } from "./lights.js";
import type { Level, Verdict } from "./ports.js";

/** What casting-monitor wrote. Only the fields used here; anything missing stays unknown. */
/** The last time it stopped without being asked. `back` is when it started again, `minutes` how long it was off at most. */
export type Stopped = { back: number; minutes: number; froze: boolean };
export type Report = {
  at: number; maintenance?: boolean;
  services: Record<string, { ok: boolean; incident?: number }>;
  resources?: { memoryFree?: number | null; diskFree?: number | null; confirmed?: boolean | null; release?: string | null };
  security?: { firewall?: string; changed?: number | null; suspicious?: number | null };
};
/** "names" means the internet answers but website names don't. */
export type Internet = "ok" | "names" | "down" | "unknown";
export type Problem = { id: string; level: Level | "alarm" | "offline"; what: string; fix: string; port?: string };
export type Heat = { name: string; celsius: number; limit: number };
/** What hotel-pair says. Null when it doesn't answer. */
export type Pair = { paired: boolean; role?: string; ready?: boolean; problem?: string | null; why?: string; note?: string; partner?: object | null };
/** What hotel-update says. Null when it doesn't answer. */
export type Update = { step: string; version: string | null; problem: string | null; percent: number | null; restart: { from: number; to: number } | null; release: string | null; at: number | null };
export type Inputs = {
  now: number; uptime: number; stopped?: Stopped | null;
  /** True once everything has worked since the device started. */
  settled: boolean; locating: boolean; report: Report | null; pendingChange: boolean;
  inspection: { state: string; infected: number } | null; pair: Pair | null; update?: Update | null;
  ports: ({ id: string; role: string } & Verdict)[]; internet: Internet; heat: Heat[];
};

const SERVICES: Record<string, [name: string, level: Level]> = {
  "casting-proxy": ["Casting", "fault"], "portal-service": ["Guest Wi-Fi", "fault"], "iptv-hls": ["TV streaming", "fault"],
  "backend": ["The main application", "fault"], "tv-landing": ["The TV home screen", "fault"], "dnsmasq": ["Guest addresses and names", "fault"],
  "nftables": ["The firewall", "fault"], "systemd-networkd": ["The network", "fault"], "network-config-service": ["Network settings", "fault"],
  "device-manager": ["TV control", "fault"], "cms": ["The staff console", "attention"], "pms-service": ["The booking system link", "attention"],
  "iptv-probe": ["TV signal checks", "attention"], "headend-service": ["TV headend", "fault"], "security-service": ["Traffic security", "attention"],
};
const portName = (id: string) => "Port " + id.replace("port", "");
const RESTART = "It restarts by itself. If this stays for ten minutes, restart the device or call support.";

export function evaluate(i: Inputs): { state: State; problems: Problem[] } {
  const problems: Problem[] = [];
  const add = (level: Problem["level"], id: string, what: string, fix: string, port?: string) => problems.push({ id, level, what, fix, ...(port ? { port } : {}) });
  const order = { alarm: 0, fault: 1, offline: 2, attention: 3 };
  for (const h of i.heat) if (h.celsius >= h.limit - 5)
    add(h.celsius >= h.limit ? "fault" : "attention", "heat:" + h.name, `${h.name} is too hot at ${h.celsius} °C`, "Check that the fans turn and the vents are clear. Cool the room.");
  // Nothing else runs on a spare, so nothing below can be checked there.
  if (i.pair?.paired && i.pair.role !== "active") {
    const { role, ready, partner, why, note } = i.pair;
    if (role === "removed") add("attention", "pair", "This device was taken out of its pair", "It stays silent. Hold the reset button for a factory reset to use it again.");
    else if (role === "spare" && !partner) add("fault", "pair", "The other device doesn’t answer, and this one hasn’t taken over", `${why || "Check the cable between the two."} If the other device is off, choose 6 in the menu on this device’s console port.`);
    else if (role === "spare" && !ready) add("attention", "pair", "This spare can’t take over yet", note || why || "It makes its copy of the hotel first.");
    problems.sort((a, b) => order[a.level] - order[b.level]);
    const worst = problems[0]?.level;
    return { state: i.locating ? "locate" : worst === "fault" ? "fault" : worst ? "attention" : role === "spare" ? "standby" : "starting", problems };
  }
  const age = i.report ? i.now - i.report.at * 1000 : Infinity;
  const report = age > -10_000 && age < 100_000 ? i.report : null;

  if (report) {
    const { firewall, suspicious, changed } = report.security ?? {};
    if (firewall === "changed") add("alarm", "firewall", "The firewall is not the one this platform installed", "Disconnect the internet cable and call support.");
    if (suspicious) add("alarm", "program", "A suspicious program is running", "Disconnect the internet cable and call support. Don’t restart, so the evidence stays.");
    if (changed) add("attention", "files", "System files changed", "Ask who worked on this device. If nobody did, call support.");
    // Two failed checks in a row open an incident. One can be a busy moment.
    for (const [id, row] of Object.entries(report.services)) {
      const known = SERVICES[id];
      if (row.incident && known) add(known[1], "service:" + id, `${known[0]} has stopped`, RESTART);
    }
    const { memoryFree, diskFree } = report.resources ?? {};
    if (diskFree != null && diskFree < 10) add("attention", "disk", "Storage is nearly full", "Delete unused videos in the media library, or call support.");
    if (memoryFree != null && memoryFree < 5) add("attention", "memory", "Memory is nearly full", "Restart the device at a quiet time. If it returns, call support.");
  }
  // Said for an hour after it is back, long enough for an alert to reach someone.
  if (i.stopped && i.now - i.stopped.back < 3_600_000 && i.now >= i.stopped.back)
    add("attention", "stopped", i.stopped.froze ? "This device froze and restarted by itself" : `This device was off for up to ${i.stopped.minutes} min without being asked`,
      i.stopped.froze ? "If it happens again, call support." : "Every setting was kept. If the power was not cut, check the plug and the socket. A battery backup (UPS) carries it through short cuts.");
  if (i.update && ["returned", "refused"].includes(i.update.step))
    add("attention", "update", `The update to ${i.update.version} was not kept`, `${i.update.problem ?? ""} The hotel runs as before. Call support before trying again.`.trim());
  if (i.pair?.problem) add("attention", "pair", "The spare device can’t take over", i.pair.problem);
  if (!i.pair && i.ports.some((p) => p.role === "PAIR")) add("attention", "pair", "The spare device can’t be checked", "Restart this device at a quiet time. If it returns, call support.");
  for (const p of i.ports) if (p.level) add(p.level, "port:" + p.id, `${portName(p.id)}: ${p.text}`, p.fix ?? "Check the cable.", p.id);
  if (i.inspection?.state === "down") add("attention", "inspection", "Traffic inspection has stopped", "Open Configuration, Security in the staff console.");
  if (i.inspection?.infected) add("attention", "infected", `${i.inspection.infected} infected ${i.inspection.infected === 1 ? "device" : "devices"} on the network`, "Open Configuration, Security in the staff console.");

  const offline = i.internet === "down" || i.internet === "names";
  const wans = i.ports.filter((p) => p.role === "WAN");
  // A missing cable already explains it.
  if (offline && !(wans.length && wans.every((p) => p.light === "lost")))
    add("offline", "internet", i.internet === "names" ? "Website names don’t work" : "The internet doesn’t answer",
      i.internet === "names" ? "Check the DNS servers under Management → DNS, then call the internet provider." : "Restart the provider’s modem. If that doesn’t help, call the internet provider.");

  problems.sort((a, b) => order[a.level] - order[b.level]);
  const has = (level: Problem["level"]) => problems.some((p) => p.level === level);
  const state = ((): State => {
    const unknown = !report || i.internet === "unknown";
    if (i.locating) return "locate";
    if (!i.settled && i.uptime < 600 && (unknown || problems.length)) return "starting";
    if (has("alarm")) return "alarm";
    if (has("fault")) return "fault";
    if (offline) return "offline";
    if (i.pendingChange || report?.resources?.confirmed === false) return "working";
    if (unknown) return "unknown";
    return problems.length ? "attention" : "healthy";
  })();
  return { state, problems };
}
