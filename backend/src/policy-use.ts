import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Plan, Policy } from "./rating.js";

/** A wide policy also says which services it was used for, as "tcp/554", and what else, as "icmp". */
export type LiveHits = Record<number, { packets: number; services?: string[]; other?: string[] }>;
/** Days nobody used it, days it was watched, and what it was used for in that time. */
export type Use = { idle: number; watched: number; services: string[]; other: string[] };
type Kept = { read: number; packets: number; idle: number; watched: number; services: string[]; other: string[] };

const ID = "policy-use", MIN = 60_000, DAY = 86_400_000, EVERY = 5 * MIN;
/** What decides which traffic a policy matches. Its name and its place in the list don't. */
function key(plan: Pick<Plan, "addressLists" | "zones" | "services">, r: Policy) {
  const list = (name?: string) => { const l = plan.addressLists?.find((v) => v.name === name); return name ? [...(l?.entries ?? []), ...(l?.six ?? []), ...(l?.hosts ?? [])].sort() : null; };
  const zones = [r.from, r.to].filter((v) => v.startsWith("zone:")).map((v) => plan.zones?.find((z) => "zone:" + z.name === v)?.networks), group = plan.services?.find((s) => r.protocol === "group" && s.name === r.service);
  return createHash("sha256").update(JSON.stringify([r.from, r.to, r.protocol, r.port ?? null, r.portEnd ?? null, r.action, list(r.sourceList), list(r.destinationList), ...(zones.length || group ? [zones, group] : []), ...(r.when ? [r.when] : [])])).digest("hex").slice(0, 16);
}
const both = (a: string[], b: string[] = []) => [...new Set([...a, ...b])].sort().slice(0, 64);

/** The gateway counts matches only until its next change or restart. This adds them up over weeks. */
export function policyUse(db: PrismaClient, from: () => Promise<{ plan: Plan; hits: LiveHits | null }>, now: () => number = Date.now) {
  const load = async () => ((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload ?? {}) as unknown as Record<string, Kept>;
  return {
    async note() {
      const { plan, hits } = await from();
      if (!hits) return;
      const before = await load(), kept: Record<string, Kept> = {}, t = now();
      plan.rules.forEach((r, i) => {
        const id = key(plan, r), h = hits[i], old = before[id];
        if (r.off || !h || kept[id]) return;
        // Time nobody was watching doesn't count as time nobody used it.
        const gap = old ? Math.min(Math.max(t - old.read, 0), 3 * EVERY) : 0, used = !old ? h.packets > 0 : h.packets > old.packets || (h.packets < old.packets && h.packets > 0);
        kept[id] = { read: t, packets: h.packets, idle: used ? 0 : (old?.idle ?? 0) + gap, watched: (old?.watched ?? 0) + gap, services: both(old?.services ?? [], h.services), other: both(old?.other ?? [], h.other) };
      });
      const payload = JSON.parse(JSON.stringify(kept));
      await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } });
    },
    async read(plan: Plan): Promise<(Use | null)[]> {
      const kept = await load();
      return plan.rules.map((r) => { const k = kept[key(plan, r)]; return k ? { idle: Math.round(k.idle / DAY), watched: Math.round(k.watched / DAY), services: k.services, other: k.other } : null; });
    },
  };
}
