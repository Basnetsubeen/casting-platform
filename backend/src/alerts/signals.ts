import { z } from "zod";

// Only these identifiers and state values may cross the property boundary.
export const serviceIds = ["backend", "casting-proxy", "cms", "tv-landing", "device-manager",
  "network-config-service", "portal-service", "pms-service", "iptv-probe", "iptv-hls",
  "dnsmasq", "nftables", "systemd-networkd", "tablets", "room-tvs", "backup",
  "feeds", "watchdog", "staff-webhook", "guest-check"] as const;
export const serviceId = z.enum(serviceIds);
const state = z.enum(["up", "warning", "down", "unknown"]);
export const signals = z.strictObject({
  checkedAt: z.number().int().positive(),
  services: z.array(z.strictObject({ id: serviceId, state })).min(1).max(serviceIds.length)
    .refine(rows => new Set(rows.map(row => row.id)).size === rows.length),
  repair: z.literal(true).optional(),
  simulated: z.literal(true).optional(),
});
export type Signals = z.infer<typeof signals>;
