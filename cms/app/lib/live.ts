// Mirrors backend/src/investigate.ts and assistant.ts.
import type { HotelEvent } from "./events";

export type Level = "critical" | "high" | "medium" | "low";
export type Step = { text: string; do?: { act: "check" | "restart"; ids: string[] }; href?: string };
export type Cause = {
  id: string; kind: string; product: "gateway" | "casting" | "tv" | "security" | "system"; level: Level; title: string; sure: "certain" | "likely" | "possible"; why: string[]; not: string[];
  devices: { id: string; name: string; room: string | null; status: string }[]; rooms: string[]; since: number | null; steps: Step[]; changes: { id: string; at: number; what: string; target?: string | null; by?: string }[]; explains: number;
};
export type Line = { id: string; name: string; state: "up" | "slow" | "down" | "unknown"; lost: number | null; ms: number | null; usual: number | null };
export type Gear = { id: string; name: string; kind: string; status: string; since: number | null };
export type Found = { at: number; cases: Cause[]; problems: number; quiet: number; missing: string[]; assistant: boolean; lines: Line[] | null; equipment: Gear[] | null };
export type Hop = { kind: "internet" | "gateway" | "equipment" | "ap" | "device"; id?: string; name: string; note: string; state: "ok" | "warn" | "bad" | "none" };
export type Reply = { source: "rules"; text: string; cases: string[]; room?: string | null } | { source: "claude"; text: string; cases: string[]; steps: { case: string; step: number }[]; looked: string[]; missing: string[] } | { source: "declined" | "unavailable" | "key" };

export type State = "ok" | "warn" | "bad" | "none";
export const SURE = { certain: "Certain", likely: "Likely", possible: "Possible" } as const;
export const LEVEL: Record<Level, [string, State]> = { critical: ["Critical", "bad"], high: ["High", "bad"], medium: ["Medium", "warn"], low: ["Low", "none"] };
const plural = (n: number, one: string) => `${n.toLocaleString()} ${n === 1 ? one : one + "s"}`;

/** The one sentence staff read first. */
export function headline(f: Found): string {
  const { cases, problems } = f, top = cases[0];
  if (!cases.length) return f.missing.length ? "No problems found in what could be read" : "Everything that was checked is working";
  if (cases.length === 1) return problems > 1 ? `One cause explains all ${problems} problems` : "One thing needs attention";
  const big = [...cases].sort((a, b) => b.explains - a.explains), few = big[0].explains + big[1].explains;
  if (problems > cases.length && big[0].explains * 2 >= problems) return `One cause explains ${big[0].explains} of ${problems} problems`;
  if (problems > cases.length && cases.length > 2 && few * 2 >= problems) return `Two causes explain ${few} of ${problems} problems`;
  return problems > cases.length ? `${plural(problems, "problem")} from ${plural(cases.length, "cause")}` : `${plural(cases.length, "thing")} need attention${top.level === "low" ? ", none of them urgent" : ""}`;
}

/** One light for each service, in the top bar. A service this person may not see is left out. */
export function services(f: Found): { id: string; label: string; state: State; say: string; href: string }[] {
  const worst = (own: Cause[]): State => (own.some((c) => c.level === "critical" || c.level === "high") ? "bad" : own.some((c) => c.level === "medium") ? "warn" : "ok");
  const out: ReturnType<typeof services> = [], say = (own: Cause[], good: string) => own.find((c) => c.level !== "low")?.title ?? good;
  if (f.lines) {
    const up = f.lines.filter((l) => l.state === "up").length, seen = f.lines.filter((l) => l.state !== "unknown").length;
    out.push({ id: "internet", label: "Internet", href: "/network/lines", state: !seen ? "none" : up === f.lines.length ? "ok" : f.lines.every((l) => l.state === "down") ? "bad" : "warn", say: !seen ? "No line has a recent reading" : `${up} of ${plural(f.lines.length, "line")} working normally` });
  }
  if (f.equipment) {
    const off = f.equipment.filter((e) => e.status === "offline"), own = f.cases.filter((c) => c.kind === "equipment" || c.kind === "socket" || c.kind === "network");
    out.push({ id: "network", label: "Network", href: "/network/equipment", state: !f.equipment.length ? "none" : off.length ? "bad" : worst(own), say: !f.equipment.length ? "No switches or access points are watched" : off.length ? `${off.map((e) => e.name).join(", ")} ${off.length === 1 ? "doesn’t" : "don’t"} answer` : say(own, `${plural(f.equipment.length, "switch or access point").replace("switch or access points", "switches and access points")} answer`) });
  }
  const devices = !f.missing.some((m) => /TVs|Chromecasts/.test(m)), alerts = !f.missing.some((m) => /alert|fault/i.test(m));
  // A stopped switch takes casting down with it, whichever product the cause belongs to.
  for (const [id, label, href, own, known] of [["casting", "Casting", "/casting/live", f.cases.filter((c) => c.product === "casting" || (c.kind !== "gear" && c.devices.some((d) => /cast/i.test(d.name)))), devices], ["tv", "TV", "/iptv", f.cases.filter((c) => c.product === "tv"), devices || alerts], ["security", "Security", "/security", f.cases.filter((c) => c.product === "security"), alerts]] as const)
    if (known) out.push({ id, label, href, state: worst(own), say: say(own, "No problems found") });
  return out;
}

/** Which Chromecasts and switches answered at an earlier moment: today's state with every later event undone. */
export function stateAt(now: { id: string; up: boolean | null }[], events: Pick<HotelEvent, "at" | "kind" | "device">[], at: number): Map<string, boolean | null> {
  const state = new Map(now.map((d) => [d.id, d.up]));
  // The first event after `at` says how things were just before it.
  for (const e of [...events].sort((a, b) => b.at - a.at)) {
    if (e.at <= at) break;
    const id = e.device?.id;
    if (!id || !state.has(id)) continue;
    if (e.kind === "device.offline" || e.kind === "equipment.down") state.set(id, true);
    else if (e.kind === "device.online" || e.kind === "equipment.up") state.set(id, false);
  }
  return state;
}

/** Whether what was typed reads like a question and not the name of a page. */
export const asks = (text: string) => /\?|^(why|what|how|is|are|does|do|can|which|when|who|where|did|has)\b/i.test(text.trim()) || text.trim().split(/\s+/).length > 3;

/** Rooms and devices that match, best first. */
export function findDevices<T extends { id: string; name: string; roomNumber?: string; ip?: string; mac?: string }>(text: string, devices: T[]): { room: string | null; device: T | null }[] {
  const q = text.trim().toLowerCase().replace(/^room\s+/, "");
  if (q.length < 2) return [];
  const rooms = [...new Set(devices.flatMap((d) => (d.roomNumber?.toLowerCase().startsWith(q) ? [d.roomNumber] : [])))].sort((a, b) => a.length - b.length || a.localeCompare(b, undefined, { numeric: true }));
  const hits = devices.filter((d) => !(d.roomNumber && rooms.includes(d.roomNumber)) && [d.name, d.ip, d.mac].some((v) => v?.toLowerCase().includes(q)));
  return [...rooms.slice(0, 4).map((room) => ({ room, device: null })), ...hits.slice(0, 4).map((device) => ({ room: null, device }))];
}
