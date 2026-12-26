import type { WifiStore } from "./wifi-store.js";
import { localDay, type Rate, type WifiCode, type WifiPlan, type WifiSession } from "./wifi.js";

/** A slower share of each plan's speed at set times. `days` counts from Sunday, 0 to 6. */
export type BusyWindow = { days: number[]; from: string; to: string; percent: number; /** Empty means every plan. */ planIds: string[] };
export type FairUse = { busy: BusyWindow[]; /** Set by the hub, and added to the hotel's own. */ standard: BusyWindow[] };
/** What staff set for one device. It stays when the guest signs in again, until `until`. */
export type DeviceRule = {
  mac: string; label: string; downKbps: number | null; upKbps: number | null; dataMb: number | null;
  blocked: boolean; /** No allowance and no busy hours. */ unlimited: boolean; until: Date | null; updatedBy: string; updatedAt: Date;
};
export type Limit = Rate & { usedBytes: number | null; dataMb: number | null; reason: "data" | "busy" | "line" | null };

const MB = 1_000_000;
/** The gateway refuses anything slower. */
const SLOWEST_KBPS = 100;
const clock = (at: Date) => `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;

/** The share of a plan's speed that applies now. A window past midnight belongs to the day it starts on. */
export function busyPercent(busy: BusyWindow[], planId: string, at: Date): number {
  const now = clock(at), today = at.getDay(), yesterday = (today + 6) % 7;
  const on = (w: BusyWindow) => w.from < w.to
    ? w.days.includes(today) && now >= w.from && now < w.to
    : (w.days.includes(today) && now >= w.from) || (w.days.includes(yesterday) && now < w.to);
  return Math.min(100, ...busy.filter((w) => (!w.planIds.length || w.planIds.includes(planId)) && on(w)).map((w) => w.percent));
}

/** Data in MB before a device slows down, or null for no limit. */
export const allowanceOf = (plan: Pick<WifiPlan, "dataMb">, code: Pick<WifiCode, "dataMb"> | null, rule: Pick<DeviceRule, "dataMb" | "unlimited"> | null): number | null =>
  rule?.unlimited ? null : rule?.dataMb ?? code?.dataMb ?? plan.dataMb;

/** The speed each session gets now, by session. Devices on one code share its data; a rule's own allowance is the device's alone. */
export async function limitsFor(store: WifiStore, sessions: WifiSession[], now: Date): Promise<Map<string, Limit>> {
  if (!sessions.length) return new Map();
  const [plans, codes, rules, { busy }, auto] = await Promise.all([
    store.listPlans().then((l) => new Map(l.map((p) => [p.id, p]))),
    store.codesById([...new Set(sessions.flatMap((s) => s.codeId ?? []))]).then((l) => new Map(l.map((c) => [c.id, c]))),
    store.deviceRules().then((l) => new Map(l.map((r) => [r.mac, r]))),
    store.fairUse().then((f) => ({ busy: [...f.busy, ...f.standard] })),
    store.autoShare(now),
  ]);
  const rows = sessions.map((s) => {
    const plan = plans.get(s.planId), code = (s.codeId && codes.get(s.codeId)) || null, rule = rules.get(s.mac) ?? null;
    return { s, plan, rule, dataMb: plan ? allowanceOf(plan, code, rule) : null, alone: rule?.dataMb != null };
  });
  const day = new Map<string, number>(), stay = new Map<string, number>();
  const add = (m: Map<string, number>, key: string, n: number) => void m.set(key, (m.get(key) ?? 0) + n);
  const counted = rows.filter((r) => r.dataMb !== null);
  if (counted.some((r) => r.plan!.dataPer === "DAY")) {
    const today = localDay(now);
    for (const u of await store.usage(today, today)) {
      add(day, u.mac, u.bytesDown + u.bytesUp);
      if (u.codeId) add(day, u.codeId, u.bytesDown + u.bytesUp);
    }
  }
  const lasting = counted.filter((r) => r.plan!.dataPer === "STAY");
  if (lasting.length) {
    // Without a code a "stay" is one plan length, so signing in again doesn't start a new allowance.
    const longest = Math.max(...lasting.map((r) => r.plan!.durationMinutes));
    const totals = await store.stayUsage(lasting.flatMap((r) => r.s.codeId ?? []), lasting.map((r) => r.s.mac), new Date(now.getTime() - longest * 60_000));
    for (const [key, n] of totals) stay.set(key, n);
  }
  return new Map(rows.map(({ s, plan, rule, dataMb, alone }) => {
    const from = plan?.dataPer === "STAY" ? stay : day;
    const usedBytes = dataMb === null ? null : from.get(s.codeId && !alone ? s.codeId : s.mac) ?? 0;
    const full = { downKbps: rule?.downKbps ?? s.downKbps, upKbps: rule?.upKbps ?? s.upKbps };
    const share = rule?.unlimited ? 100 : busyPercent(busy, s.planId, now);
    const over = usedBytes !== null && usedBytes >= dataMb! * MB;
    // While a line is full. Nobody is slowed below the floor for it, and a plan that is slower than the floor keeps its speed.
    const tuned = auto && !rule?.unlimited && !auto.keep.includes(s.planId) ? auto : null;
    const slow = (kbps: number, cap: number) => Math.min(kbps, Math.max(SLOWEST_KBPS, Math.round((kbps * share) / 100)), tuned ? Math.max(tuned.floorKbps, Math.round((kbps * tuned.share) / 100)) : Infinity, over ? cap : Infinity);
    const downKbps = slow(full.downKbps, plan?.slowDownKbps ?? Infinity), upKbps = slow(full.upKbps, plan?.slowUpKbps ?? Infinity);
    return [s.id, { downKbps, upKbps, usedBytes, dataMb, reason: over ? "data" : tuned && (downKbps < Math.min(full.downKbps, (full.downKbps * share) / 100) || upKbps < Math.min(full.upKbps, (full.upKbps * share) / 100)) ? "line" : share < 100 ? "busy" : null }];
  }));
}
