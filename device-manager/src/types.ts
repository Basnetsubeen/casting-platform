import { z } from "zod";

/** What the device physically is. */
export const DEVICE_KINDS = ["tv", "cast-dongle", "stb"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

/**
 * The software platform decides which adapters can talk to it.
 * chromecast: Google Cast receiver dongle (gen 1-3, Ultra) — cast only.
 * android-tv: Android TV / Google TV (TVs and Google TV dongles) — cast + adb.
 * samsung-tizen / lg-webos / philips: hospitality TVs; vendor SDK not integrated yet.
 * generic: anything else on the network — reachability only.
 */
export const PLATFORMS = [
  "chromecast",
  "android-tv",
  "samsung-tizen",
  "lg-webos",
  "philips",
  "generic",
] as const;
export type Platform = (typeof PLATFORMS)[number];

export const DEVICE_STATUSES = ["online", "degraded", "offline", "unknown"] as const;
export type DeviceStatus = (typeof DEVICE_STATUSES)[number];

export type AdbState = "authorized" | "unauthorized" | "unreachable" | "not-installed";

export interface CheckResult {
  id: string;
  label: string;
  /** null = not applicable / skipped */
  ok: boolean | null;
  detail: string;
  /** What an admin should do when this check fails. */
  hint?: string;
}

export interface NowPlaying {
  appId: string;
  /** The app only. What a guest watches is never read. */
  title: string;
}

export interface DeviceState {
  status: DeviceStatus;
  lastSeen?: string;
  lastChecked?: string;
  checks: CheckResult[];
  nowPlaying?: NowPlaying | null;
  volume?: { level: number; muted: boolean } | null;
  power?: "on" | "standby" | null;
  /** Wi-Fi strength in dBm. Null when the device does not report it. */
  wifiSignal?: number | null;
  adbState?: AdbState;
}

export interface Device {
  id: string;
  name: string;
  kind: DeviceKind;
  platform: Platform;
  brand: string;
  model?: string;
  roomNumber?: string;
  ip: string;
  mac?: string;
  serial?: string;
  firmware?: string;
  /** Chromecast built into a TV (android-tv, or a vendor TV with Cast). */
  castBuiltIn: boolean;
  /** Google Cast device id from mDNS, used to match discovery results. */
  castId?: string;
  notes?: string;
  /** Its MAC address was read from the network, so a different one at its address means another device. */
  macSeen?: true;
  /** Another device uses this address now. Never probe or control it until it is seen again. */
  addressLost?: true;
  /** Staff listed it for its room in Device setup, so casting may follow it. */
  placed?: true;
  /** The address before it last moved. */
  previousIp?: string;
  /** Set up before it said what it is. Setup keeps asking. */
  detailsPending?: true;
  createdAt: string;
  updatedAt: string;
  state: DeviceState;
}

export type EventLevel = "info" | "warn" | "error";
export type EventType = "status" | "action" | "device" | "discovery" | "diagnostic" | "test";

export interface DeviceEvent {
  id: string;
  at: string;
  deviceId?: string;
  level: EventLevel;
  type: EventType;
  message: string;
}

/** A device staff entered before it arrived. */
export interface Expected {
  id: string;
  roomNumber: string;
  kind: DeviceKind;
  name?: string;
  mac?: string;
  serial?: string;
  addedAt: string;
  addedBy: string;
}

/** A device seen on a chosen network that nobody registered. */
export interface Arrival {
  id: string;
  ip: string;
  mac?: string;
  castId?: string;
  firstSeen: string;
  lastSeen: string;
  found: Partial<Pick<Device, "kind" | "platform" | "brand" | "model" | "firmware" | "serial" | "mac" | "castBuiltIn">>;
  ignored?: true;
  problem?: string;
}

export interface StoreData {
  devices: Device[];
  events: DeviceEvent[];
  networks: string[];
  expected: Expected[];
  arrivals: Arrival[];
}

const ipv4 = z
  .string()
  .regex(/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/, "Must be an IPv4 address");
const mac = z
  .string()
  .regex(/^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/, "Must be a MAC address like AA:BB:CC:DD:EE:FF");

export const deviceCreateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  kind: z.enum(DEVICE_KINDS),
  platform: z.enum(PLATFORMS),
  brand: z.string().trim().max(40).optional(),
  model: z.string().trim().max(80).optional(),
  roomNumber: z.string().trim().max(20).optional(),
  ip: ipv4,
  mac: mac.optional(),
  serial: z.string().trim().max(80).optional(),
  castBuiltIn: z.boolean().optional(),
  castId: z.string().max(64).optional(),
  notes: z.string().max(500).optional(),
});
export type DeviceCreate = z.infer<typeof deviceCreateSchema>;

export const deviceUpdateSchema = deviceCreateSchema.partial();
export type DeviceUpdate = z.infer<typeof deviceUpdateSchema>;

export const DEFAULT_BRAND: Record<Platform, string> = {
  chromecast: "Google",
  "android-tv": "Android TV",
  "samsung-tizen": "Samsung",
  "lg-webos": "LG",
  philips: "Philips",
  generic: "Other",
};

export function normalizeMac(value: string): string {
  return value.replace(/-/g, ":").toUpperCase();
}
