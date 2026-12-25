import { SWEEP_SID, UPLOAD_SID } from "./habits.js";
import type { Threat } from "./inspector.js";

/** The stages of an attack in the order they usually happen, named as in MITRE ATT&CK. */
export const STAGES = ["Reconnaissance", "Resource development", "Initial access", "Execution", "Persistence", "Privilege escalation", "Defense evasion", "Credential access", "Discovery", "Lateral movement", "Collection", "Command and control", "Exfiltration", "Impact"] as const;
type Stage = (typeof STAGES)[number];
export type Case = { at: number; by: string; note: string };
export interface Incident {
  id: string; device: Threat["device"]; network: string; from: number; to: number; events: number; score: number; level: "low" | "medium" | "high";
  stages: Stage[]; techniques: string[]; advice: "infected" | "snooping" | "attacked"; blocked: boolean; state: "open" | "closed"; note?: string; by?: string; closedAt?: number; threats: number[];
}
/** The same device this long after its last event is a new story. */
const GAP = 24 * 3_600_000;
const LATE: Stage[] = ["Command and control", "Exfiltration", "Impact"];

/** The signature's own stage where it names one, else the usual one for its kind. */
export function stageOf(t: Threat): Stage {
  const named = STAGES.find((s) => s.toLowerCase() === t.tactic?.replaceAll("_", " ").toLowerCase());
  if (named) return named;
  const kind = /^ET (\w+)/.exec(t.title)?.[1] ?? t.category;
  if (/SCAN/.test(kind)) return t.outgoing ? "Discovery" : "Reconnaissance";
  if (/Decoy/.test(kind)) return "Discovery";
  if (/Impostor/.test(kind)) return "Credential access";
  if (/PHISHING/.test(kind)) return "Credential access";
  if (/COINMINER|DOS|Flood/.test(kind)) return "Impact";
  if (/ATTACK_RESPONSE/.test(kind)) return "Execution";
  if (/Hidden data/.test(kind)) return "Exfiltration";
  if (/Own signature/.test(kind)) return t.outgoing ? "Discovery" : "Initial access";
  if (/Unusual/.test(kind)) return t.sid === UPLOAD_SID ? "Exfiltration" : t.sid === SWEEP_SID ? "Discovery" : "Command and control";
  if (/MALWARE|WORM|ADWARE|Made-up names|List/.test(kind)) return "Command and control";
  return t.outgoing && !/File/.test(kind) ? "Lateral movement" : "Initial access";
}

/** Joins each device's events into one story, with how urgent it is and why. */
export function incidentsOf(threats: Threat[], cases: Record<string, Case>): Incident[] {
  const groups: Threat[][] = [], latest = new Map<string, Threat[]>();
  for (const t of [...threats].sort((a, b) => a.at - b.at)) {
    const key = t.device.mac ?? t.network + t.device.ip, open = latest.get(key);
    if (open && t.at - Math.max(...open.map((o) => o.last)) < GAP) open.push(t);
    else { const fresh = [t]; groups.push(fresh); latest.set(key, fresh); }
  }
  return groups.map((g): Incident => {
    const last = g.at(-1)!, to = Math.max(...g.map((t) => t.last)), stages = STAGES.filter((s) => g.some((t) => stageOf(t) === s));
    const own = g.filter((t) => t.outgoing), loose = own.some((t) => !t.blocked), kinds = new Set(g.map((t) => t.sid)).size;
    const worst = g.some((t) => t.severity === "Critical") ? 50 : g.some((t) => t.severity === "Major") ? 35 : 15;
    const score = Math.min(100, worst + (loose ? 25 : own.length ? 10 : 0) + (stages.length - 1) * 10 + Math.min(15, (kinds - 1) * 3));
    const id = String(g[0].id), closed = cases[id];
    return {
      id, device: last.device, network: last.network, from: g[0].at, to, events: g.reduce((n, t) => n + t.count, 0), score, level: score >= 70 ? "high" : score >= 45 ? "medium" : "low",
      stages, techniques: [...new Set(g.flatMap((t) => (t.technique ? [t.technique] : [])))].sort(),
      advice: !own.length ? "attacked" : own.some((t) => LATE.includes(stageOf(t))) ? "infected" : "snooping", blocked: g.every((t) => t.blocked),
      ...(closed && to <= closed.at ? { state: "closed" as const, note: closed.note, by: closed.by, closedAt: closed.at } : { state: "open" as const }), threats: g.map((t) => t.id),
    };
  }).sort((a, b) => (a.state === b.state ? b.score - a.score || b.to - a.to : a.state === "open" ? -1 : 1));
}
