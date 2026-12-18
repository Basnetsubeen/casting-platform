import { z } from "zod";
import type { SiteRight } from "../permissions.js";
import { kbps } from "../wifi-schema.js";

/** Actions hotel staff send from the hub. Validated on the hub, again on the hotel, then by the hotel's own route. */
const ref = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);
export const siteAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("guests.list") }).strict(),
  z.object({ action: z.literal("guests.speed"), session: ref, downKbps: kbps, upKbps: kbps }).strict(),
  z.object({ action: z.literal("codes.list") }).strict(),
  z.object({
    action: z.literal("codes.create"),
    kind: z.enum(["GUEST", "SHARED"]),
    planId: ref,
    count: z.number().int().min(1).max(50),
    validUntil: z.iso.datetime({ offset: true }).optional(),
    note: z.string().trim().max(80).optional(),
  }).strict(),
  z.object({ action: z.literal("codes.revoke"), code: ref }).strict(),
]);
export type SiteAction = z.infer<typeof siteAction>;
export const siteTask = z.object({ kind: z.literal("site"), request: siteAction }).strict();

export const actionRight: Record<SiteAction["action"], SiteRight> = {
  "guests.list": "site.guests.view",
  "guests.speed": "site.wifi.bandwidth",
  "codes.list": "site.wifi.codes",
  "codes.create": "site.wifi.codes",
  "codes.revoke": "site.wifi.codes",
};
export const actionLabel: Record<SiteAction["action"], string> = {
  "guests.list": "Guest devices",
  "guests.speed": "Guest speed",
  "codes.list": "Access codes",
  "codes.create": "New access codes",
  "codes.revoke": "Revoke access code",
};

// Hub only. What a hotel returns for a read (guest devices, codes) lives here, in memory, for at most
// 10 minutes and only for the account that asked. Never in the database, logs, reports or alerts.
const kept = new Map<string, { account: string; data: unknown; until: number }>();
export function keepResult(task: string, account: string, data: unknown) {
  const now = Date.now();
  for (const [k, v] of kept) if (v.until <= now) kept.delete(k);
  kept.set(task, { account, data, until: now + 600_000 });
}
export function takeResult(task: string, account: string) {
  const hit = kept.get(task);
  return hit && hit.account === account && hit.until > Date.now() ? hit.data : undefined;
}
