import { z } from "zod";
import type { Signals } from "../alerts/signals.js";
import { serviceId, serviceIds } from "../alerts/signals.js";
import type { inventory } from "./report.js";

type Counts = ReturnType<typeof inventory>;
type Id = Signals["services"][number]["id"];
const point = z.strictObject({
  at: z.number().int(), score: z.number().int().min(0).max(100),
  failed: z.array(serviceId), degraded: z.array(serviceId), verified: z.array(serviceId),
  faults: z.number(), devices: z.number(), overdue: z.number(), tablets: z.number(),
  simulated: z.boolean(),
});
type Point = z.infer<typeof point>;
const history = z.array(point).max(60);
export const clearHealth = { serviceChecks: [], healthSimulated: false, healthScore: null, forecastKeys: [], flagged: [], healthWindow: [] };
const rate = (n: number, total: number) => total ? n / total : 0;

// A warning is evidence for an operator to investigate. It never authorizes a restart.
function predict(window: Point[]) {
  const end = window.at(-1)!;
  const recent = window.filter(p => end.at - p.at <= 15 * 60000);
  const findings: { id: Id; reason: string; evidence: string }[] = [];
  if (recent.length < 3 || end.at - recent[0].at < 90000) return findings;
  const [a,b,c] = recent.slice(-3);
  // Only extrapolate a consistent decline over comparable checks. Limit the
  // horizon and use the slower of the two observed rates to avoid overreaction.
  const comparable = [a,b].every(p => p.verified.length === c.verified.length &&
    p.verified.every(id=>c.verified.includes(id)) && p.devices === c.devices && p.tablets === c.tablets);
  const slope = Math.min((a.score-b.score)/(b.at-a.at), (b.score-c.score)/(c.at-b.at));
  const minutes = Math.ceil((c.score-79)/slope/60000);
  const trigger = c.degraded.find(id=>!b.degraded.includes(id)) ??
    (c.faults>a.faults ? "device-manager" : c.overdue>a.overdue ? "tablets" : undefined);
  if (trigger && c.verified.includes(trigger) && !c.failed.includes(trigger) &&
      comparable && c.at-a.at >= 90000 && c.score >= 80 && a.score-c.score >= 5 &&
      slope>0 && minutes<=10) {
    findings.push({id:trigger, reason:"Score may fall below 80",
      evidence:[a.score,b.score,c.score].join(", then ") + ". About " + minutes +
        (minutes===1 ? " minute" : " minutes") + " if the decline continues"});
  }
  for (const id of end.verified) {
    // Keep the second interruption visible while the service is still down.
    // Binary services such as the portal never send a warning state.
    const continuing = c.at-a.at >= 90000 && recent.slice(-3).every(p => p.degraded.includes(id));
    if (continuing) {
      findings.push({ id, reason: "Sustained degradation", evidence: "At least 3 consecutive degraded checks" });
      continue;
    }
    let interruptions = 0, previousUp = false;
    for (const p of recent) {
      const bad = p.degraded.includes(id) || p.failed.includes(id);
      if (previousUp && bad) interruptions++;
      previousUp = p.verified.includes(id) && !bad;
    }
    if (interruptions >= 2)
      findings.push({ id, reason: "Intermittent faults", evidence: interruptions + " interruptions in the last 15 minutes" });
  }
  for (const [id,field,total] of [["device-manager","faults","devices"],["tablets","overdue","tablets"]] as const) {
    if (a[total] < 3 || a[total] !== b[total] || b[total] !== c[total] || c.at-a.at < 90000 ||
        ![a,b,c].every(p => p.verified.includes(id)) || c.failed.includes(id)) continue;
    if (a[field] < b[field] && b[field] < c[field] && (c[field]-a[field])/c[total] >= 0.05)
      findings.push({ id, reason: field === "faults" ? "Device faults rising" : "More iPads overdue",
        evidence: [a,b,c].map(p=>p[field]).join(", then ") + " of " + c[total] + " over 3 checks" });
  }
  return findings;
}

export function assess(input: Signals | undefined, counts: Counts, stored: unknown, now: number) {
  const unavailable = { ...clearHealth, healthReport: {} };
  if (!input || now - input.checkedAt > 90000 || input.checkedAt > now + 10000) return unavailable;
  const ids = (s: string) => input.services.filter(r=>r.state===s).map(r=>r.id);
  const failed = ids("down"), degraded = ids("warning");
  const verified = input.services.filter(r=>r.state!=="unknown").map(r=>r.id);
  if (!verified.length) return unavailable;
  // Fixed service penalties prevent a single outage disappearing in a large hotel.
  const losses = {
    failed: Math.min(60, failed.length * 25),
    degraded: Math.min(30, degraded.length * 8),
    coverage: Math.ceil(15 * ids("unknown").length / input.services.length),
    devices: counts.managerDown ? 15 : Math.ceil(15 * rate(counts.faults + counts.unknown, counts.devices)),
    tablets: Math.ceil(10 * rate(counts.overdue, counts.tablets)),
    recovery: counts.recoveryStatus === "incident" ? 15 : counts.recoveryStatus === "unknown" ? 5 : 0,
    incidents: counts.inventory.alerts?.some(a=>a.severity==="critical") ? 15 : 0,
  };
  const score = Math.max(0, 100 - Object.values(losses).reduce((s,n)=>s+n,0));
  const at = input.checkedAt, simulated = !!input.simulated;
  const parsed = history.safeParse(stored);
  const previous = parsed.success ? parsed.data : [];
  const last = previous.at(-1);
  // Poll retries cannot create additional evidence. A disconnect starts a new baseline.
  const keep = last && at >= last.at && at-last.at <= 180000 && last.simulated === simulated;
  const samples = keep ? previous.filter(p=>at-p.at <= 3600000 && at-p.at >= 30000).slice(-59) : [];
  samples.push({at,score,failed,degraded,verified,simulated,devices:counts.devices,faults:counts.faults,
    tablets:counts.tablets,overdue:counts.overdue});
  const predictions = predict(samples);
  const forecastKeys = [...new Set(predictions.map(p=>p.id))];
  const flagged = serviceIds.filter(id=>failed.includes(id) || degraded.includes(id) || forecastKeys.includes(id));
  return {
    serviceChecks: input.services.map(s=>s.id+":"+s.state), healthSimulated: simulated,
    healthScore: score, healthWindow: samples, forecastKeys, flagged,
    healthReport: { at, simulated, repair: !!input.repair, losses, services: input.services, predictions,
      timeline: samples.map(p=>({at:p.at,score:p.score})) },
  };
}
