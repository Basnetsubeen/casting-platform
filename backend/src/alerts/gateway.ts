import { z } from "zod";
import type { CheckResult } from "./engine.js";
import type { Signals } from "./signals.js";

const port = z.string().regex(/^port[1-6]$/);
const cableHealth = z.object({
  phase: z.enum(["live", "error", "starting", "stale"]),
  sampledAt: z.number().int(),
  checked: z.array(port).max(6),
  restored: z
    .array(z.object({ port, peer: port, at: z.number().int() }))
    .max(30)
    .optional(),
  rows: z
    .array(z.object({ port, peer: port, status: z.enum(["isolated", "checking", "protected", "failed"]) }))
    .max(15),
});

// Ignore addresses, probe targets, drafts, history and operator details.
export const gateway = z.object({
  loopGuard: cableHealth.optional(),
  capacity: z.object({
    used: z.number().int().nonnegative(), limit: z.number().int().positive(),
  }).nullable().optional().catch(null),
  sampledAt: z.number().int().optional(),
  simulation: z.boolean(), pending: z.object({ deadline: z.number() }).nullable(),
  ports: z.array(z.object({ portId: z.string(), state: z.string() })),
  config: z.object({ ports: z.array(z.object({
    portId: z.string(), role: z.string(), uplink: z.object({}).nullish(),
  })) }),
  uplinks: z.object({
    links: z.array(z.object({
      id: z.string(), healthy: z.boolean(), active: z.boolean(), stabilizing:z.number().int().positive().optional(), checked: z.number().int(),
    })),
    error: z.string().nullable().optional(),
  }).optional().catch(undefined),
  joined: z.array(z.object({ portId: z.string(), ports: z.array(z.object({ portId: z.string(), state: z.string() })).nullable() })).optional().catch(undefined),
  pair: z.object({ role: z.string(), problem: z.string().max(300).nullable() }).optional().catch(undefined),
  routing: z.enum(["learned","waiting","off","simulation"]).optional(),
  routingWatch: z.object({ online: z.boolean(), total: z.number().int().nonnegative() }).optional(),
  routingPeers: z.array(z.object({ bfdMismatch:z.boolean().optional(), bfd: z.enum(["up","down","unknown"]).optional() })).optional(),
  multicast: z.string().optional().catch(undefined),
});

type Status = { state: Signals["services"][number]["state"]; detail: string; observation?: string };

/** Faults inside the hotel that leave internet working. */
function insideProblem(g: z.infer<typeof gateway>): string | null {
  if (g.pending || g.simulation) return null;
  const number = (id: string) => id.replace("port", "");
  for (const { portId, ports } of g.joined ?? []) {
    if (!ports) return "The joined link on port " + number(portId) + " can't be read. Check the gateway journal.";
    const lost = ports.filter((p) => p.state === "no-link"), apart = ports.filter((p) => p.state === "not-joined");
    if (lost.length) return "Joined link reduced. No cable on port " + lost.map((p) => number(p.portId)).join(", ") + ".";
    if (apart.length) return "The switch has not joined port " + apart.map((p) => number(p.portId)).join(", ") + ". Set up LACP on its side.";
  }
  if (g.multicast === "stopped") return "TV multicast has stopped. TVs may lose their channels.";
  return g.pair?.problem ? "Spare device: " + g.pair.problem : null;
}
export function gatewayStatus(g: z.infer<typeof gateway>, now: number): Status {
  const status = lineStatus(g, now);
  const problems = [insideProblem(g)];
  if (!g.pending && !g.simulation) {
    if (g.capacity === null) problems.push("Firewall connection counters unavailable. Check the gateway.");
    if (g.capacity) {
      const ratio = g.capacity.used / g.capacity.limit;
      if (ratio >= 0.95) problems.push("Firewall connection table nearly full. New sessions may fail. Review traffic immediately.");
      else if (ratio >= 0.8) problems.push("Firewall connection table at 80% capacity or higher. Review guest demand and traffic sources.");
    }
    const issue=cableStatus(g,now);
    if(issue)problems.push(issue);
    if (g.routingWatch && !g.routingWatch.online) problems.push("Route monitoring unavailable. Check the gateway journal.");
    if (g.routingWatch?.total) problems.push("Route instability detected. Review affected prefixes in Network → Routes.");
    if (g.routingPeers?.some(p => p.bfd && p.bfd !== "up")) problems.push("BFD session unavailable. Check the peer and transit link.");
    else if (g.routingPeers?.some(p=>p.bfdMismatch)) problems.push("Rapid BFD timer mismatch. Check both routers.");
    else if (g.routing === "waiting") problems.push("Dynamic routing incomplete. Check peer sessions and approved routes.");
  }
  const inside = problems.filter(Boolean).join(" ");
  if (!inside || !["up", "warning"].includes(status.state)) return status;
  return { ...status, state: "warning", detail: status.state === "up" ? inside : status.detail + " " + inside };
}

function lineStatus(g: z.infer<typeof gateway>, now: number): Status {
  if (g.pending && g.pending.deadline < now - 30_000)
    return {state:"down", detail:"Rollback overdue. Check the gateway journal."};
  if (g.simulation) return {state:"up", detail:"Gateway simulator connected"};

  const wan = g.config.ports.filter(p => p.role === "WAN");
  const disconnected = (id: string) => ["down","lowerlayerdown","missing"].includes(
    g.ports.find(p => p.portId === id)?.state ?? "missing");
  if (!wan.length || wan.every(p => disconnected(p.portId)))
    return {state:"down", detail:"No WAN link available. Check port assignments and cabling."};

  const routingError = "WAN routing update failed. Inspect the gateway journal.";
  const pending = g.pending ? " Network change awaiting confirmation." : "";
  if (wan.length === 1 && !wan[0].uplink) {
    if (g.uplinks?.error) return {state:"warning", detail:routingError};
    return {state:"up", detail:"WAN link present. Upstream reachability is unmonitored." + pending};
  }

  // The sampler already debounces link changes. A cold, incomplete or stalled
  // sampler cannot confirm recovery. Probes precede the snapshot and receipt.
  const links = g.uplinks?.links ?? [];
  const byId = new Set(links.map(l => l.id));
  const latest = Math.min(now, g.sampledAt ?? now);
  if (links.length !== wan.length || byId.size !== wan.length ||
      new Set(wan.map(p => p.portId)).size !== wan.length || wan.some(p => !byId.has(p.portId)) ||
      links.some(l => l.checked < now - 15_000 || l.checked > latest))
    return {state:"unknown", detail:"WAN checks are incomplete or stale. " +
      (g.uplinks?.error ? routingError : "Check the gateway sampler and port assignments.")};

  const healthy = links.filter(l => l.healthy && !disconnected(l.id));
  const observation = String(Math.min(...links.map(l => l.checked)));
  if (!healthy.length && links.some(l => l.active && !disconnected(l.id)))
    return {state:"warning", observation, detail:"Every internet line is over its limits for delay, jitter or loss. The hotel is still online. Contact each provider."};
  if (!healthy.some(l => l.active))
    return {state:"down", observation, detail:"No healthy active WAN route. Check providers, probe targets and routing."};
  if (g.uplinks?.error)
    return {state:"warning", detail:routingError};
  const recovering = healthy.filter(l => l.stabilizing).map(l => l.id);
  if (recovering.length)
    return {state:"warning", observation, detail:"Repeated WAN failures on " + recovering.join(", ") + ". Waiting for 15 seconds of stability before failback."};
  if (healthy.length < wan.length || wan.length === 1)
    return {state:"warning", observation, detail:"WAN redundancy reduced. Healthy links remaining " + healthy.length + ". Check each provider and cable."};
  return {state:"up", observation, detail:healthy.length + " WAN links healthy." + pending};
}

type Gateway = z.infer<typeof gateway>;
function fresh(g: Gateway, now: number) {
  const l = g.loopGuard;
  return !!l && l.phase === "live" && l.sampledAt <= now && now - l.sampledAt < 15000;
}
function cableStatus(g: Gateway, now: number) {
  if (!g.loopGuard) return null;
  if (!fresh(g, now)) return "Cable protection unverified. Check the network map.";
  if (g.loopGuard.rows.length) return "Cable loop detected. Check the network map.";
  return null;
}

export function cableAlerts(g: Gateway, now: number) {
  const conditions: CheckResult["conditions"] = [],
    skipped: string[] = [],
    readings = new Map<string, string>();
  const impact: Partial<Record<"cast" | "wifi" | "iptv" | "room" | "launch", CheckResult["conditions"][number]>> = {};
  const events: { name: string; action: string; at: number }[] = [];
  const result = { conditions, skipped, readings, impact, events };
  const guard = g.loopGuard;
  if (g.simulation || g.pending || !guard) {
    skipped.push("cable:");
    return result;
  }
  for (const recovery of guard.restored ?? []) {
    if (recovery.at <= now && recovery.at > now - 86400000)
      events.push({
        name: "Cable isolation · Port " + recovery.port.slice(-1) + " (peer " + recovery.peer.slice(-1) + ")",
        at: Math.floor(recovery.at / 1000),
        action: "restored",
      });
  }
  const active = fresh(g, now);
  if (!active) {
    conditions.push({
      key: "cable:coverage",
      kind: "security",
      severity: "warning",
      title: "Cable monitoring unavailable",
      detail:
        "Check the gateway service, probe permissions and network firewall. Existing isolation may still be active.",
      page: "system-status",
    });
  }
  // Unique sample IDs also debounce recovery. Missing checks cannot close an incident.
  for (let i = 1; i <= 6; i++)
    for (let j = i + 1; j <= 6; j++) {
      const a = "port" + i,
        b = "port" + j,
        key = "cable:pair:" + a + ":" + b;
      const row = guard.rows.find((r) => (r.port === a && r.peer === b) || (r.peer === a && r.port === b));
      if (!active && !(guard.phase === "error" && row?.status === "failed")) {
        skipped.push(key);
        continue;
      }
      const reading = String(guard.sampledAt);
      readings.set(key, reading);
      if (!row) continue;
      const remedy =
        row.status === "protected"
          ? "Both ports are protected. Remove the patch manually."
          : row.status === "failed"
            ? "Isolation could not be verified. Disconnect the loop and check firewall hooks."
            : row.status === "checking"
              ? "Recabling detected. Waiting for three clean checks."
              : "Port " +
                row.port.slice(-1) +
                " isolated. Remove the loop and reconnect this port to the correct network.";
      const roles = [a, b].map((id) => g.config.ports.find((p) => p.portId === id)?.role);
      const services = [
        roles.includes("HOTSPOT") ? "guest Wi-Fi and casting" : "",
        roles.includes("IPTV") ? "IPTV and radio" : "",
      ].filter(Boolean);
      const incident: CheckResult["conditions"][number] = {
        key,
        reading,
        kind: "security",
        severity: "critical",
        page: "system-status",
        title: "Cable loop on ports " + i + " and " + j,
        detail: remedy + (services.length ? " Check " + services.join(" and ") + "." : ""),
      };
      conditions.push(incident);
      if (roles.includes("HOTSPOT")) impact.cast = impact.wifi = impact.launch = incident;
      if (roles.includes("IPTV")) impact.iptv = incident;
    }
  return result;
}
