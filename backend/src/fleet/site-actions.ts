import { z } from "zod";
import type { SiteRight } from "../permissions.js";
import { website } from "../hotel-website.js";
import { allowedDeviceBody, kbps } from "../wifi-schema.js";

/** Actions hotel staff send from the hub. Validated on the hub, again on the hotel, then by the hotel's own route. */
const ref = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);
const text = (max: number) => z.string().trim().max(max);
// Images are links, as in the hotel's own editors: https or a path on the hotel's own server.
const image = z.string().trim().max(500).regex(/^(https:\/\/|\/(?!\/))\S*$/, "Use an https:// link or a path starting with /").nullable();
const room = z.string().min(1).max(128).nullable();
const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/);
// Up to 4 MB once decoded, the same limit as the hotel's own image upload.
const picture = { mime: z.enum(["image/png", "image/jpeg", "image/webp"]), dataBase64: z.string().min(1).max(5_600_000).regex(/^[A-Za-z0-9+/]+={0,2}$/, "Invalid image data") };
export const castFields = z.object({
  hotelName: text(80).min(1), subtitle: text(120), welcomeTitle: text(120).min(1), welcomeMessage: text(600).nullable(),
  logoUrl: image, backgroundImageUrl: image, heroImageUrl: image, tvBackgroundImageUrl: image,
  primaryColor: colour, secondaryColor: colour, websiteUrl: website,
}).partial().strict();
export const portalFields = z.object({
  hotelName: text(80).min(1), headline: text(64), welcomeText: text(300), helpText: text(600).min(1), brandColor: colour,
}).partial().strict();
export const siteAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("device.check"), device: z.guid(), room: room }).strict(),
  z.object({ action: z.literal("device.restart"), device: z.guid(), room: room }).strict(),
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
  z.object({ action: z.literal("devices.list") }).strict(),
  z.object({ action: z.literal("devices.add"), device: allowedDeviceBody }).strict(),
  z.object({ action: z.literal("devices.remove"), device: ref }).strict(),
  z.object({ action: z.literal("review.list") }).strict(),
  z.object({ action: z.literal("review.decide"), item: ref, choice: ref, note: text(500) }).strict(),
  z.object({ action: z.literal("media.upload"), name: text(120).min(1), ...picture }).strict(),
  z.object({ action: z.literal("portal.image"), slot: z.enum(["logo", "background"]), ...picture }).strict(),
  z.object({ action: z.literal("cast.get") }).strict(),
  z.object({ action: z.literal("cast.save"), changes: castFields }).strict(),
  z.object({ action: z.literal("portal.get") }).strict(),
  z.object({ action: z.literal("portal.save"), changes: portalFields }).strict(),
  z.object({ action: z.literal("tv.get") }).strict(),
  z.object({ action: z.literal("tv.theme"), theme: ref, logoUrl: image, backgroundImageUrl: image }).strict(),
  z.object({ action: z.literal("tv.icons"), class: ref, icons: z.record(z.string().min(1).max(40), z.string().regex(/^[a-z0-9-]{1,40}$/)) }).strict(),
]);
export type SiteAction = z.infer<typeof siteAction>;
export const siteTask = z.object({ kind: z.literal("site"), request: siteAction }).strict();

/** Any one of the listed rights allows the action. */
export const actionRight: Record<SiteAction["action"], SiteRight | SiteRight[]> = {
  "media.upload": ["site.content.tv", "site.content.cast"],
  "portal.image": "site.content.portal",
  "device.check": "site.devices.check",
  "device.restart": "site.devices.restart",
  "guests.list": "site.guests.view",
  "guests.speed": "site.wifi.bandwidth",
  "codes.list": "site.wifi.codes",
  "codes.create": "site.wifi.codes",
  "codes.revoke": "site.wifi.codes",
  "devices.list": "site.network.allowlist",
  "devices.add": "site.network.allowlist",
  "devices.remove": "site.network.allowlist",
  "review.list": "site.review",
  "review.decide": "site.review",
  "cast.get": "site.content.cast",
  "cast.save": "site.content.cast",
  "portal.get": "site.content.portal",
  "portal.save": "site.content.portal",
  "tv.get": "site.content.tv",
  "tv.theme": "site.content.tv",
  "tv.icons": "site.content.tv",
};
export const actionLabel: Record<SiteAction["action"], string> = {
  "device.check": "Device check",
  "device.restart": "Device restart",
  "guests.list": "Guest devices",
  "guests.speed": "Guest speed",
  "codes.list": "Access codes",
  "codes.create": "New access codes",
  "codes.revoke": "Revoke access code",
  "devices.list": "Allowed devices",
  "devices.add": "Add allowed device",
  "devices.remove": "Remove allowed device",
  "review.list": "Waiting for a decision",
  "review.decide": "Decision",
  "media.upload": "Image upload",
  "portal.image": "Guest page image",
  "cast.get": "Casting page",
  "cast.save": "Casting page change",
  "portal.get": "Guest page",
  "portal.save": "Guest page change",
  "tv.get": "TV design",
  "tv.theme": "TV images",
  "tv.icons": "TV icons",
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

export const mayRun = (rights: readonly string[], action: SiteAction["action"]) => [actionRight[action]].flat().some((r) => rights.includes(r));

// Hub only. An uploaded image waits here, never in the task table, until the hotel collects it.
const images = new Map<string, { data: string; until: number }>();
export function holdImage(task: string, data: string) {
  const now = Date.now();
  for (const [k, v] of images) if (v.until <= now) images.delete(k);
  images.set(task, { data, until: now + 180_000 });
}
export function takeImage(task: string) {
  const hit = images.get(task);
  images.delete(task);
  return hit && hit.until > Date.now() ? hit.data : undefined;
}
export const dropImage = (task: string) => void images.delete(task);
