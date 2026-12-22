"use client";

import { useCallback, useEffect, useState } from "react";
import { backendUrl } from "../lib/cms-config";

// Mirrors device-manager/src/types.ts (the service is the source of truth).
export type DeviceStatus = "online" | "degraded" | "offline" | "unknown";
export type Platform = "chromecast" | "android-tv" | "samsung-tizen" | "lg-webos" | "philips" | "generic";
export type DeviceKind = "tv" | "cast-dongle" | "stb";

export type CheckResult = { id: string; label: string; ok: boolean | null; detail: string; hint?: string };

export type Device = {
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
  castBuiltIn: boolean;
  notes?: string;
  state: {
    status: DeviceStatus;
    lastSeen?: string;
    lastChecked?: string;
    checks: CheckResult[];
    nowPlaying?: { appId: string; title: string; status?: string } | null;
    volume?: { level: number; muted: boolean } | null;
    power?: "on" | "standby" | null;
    wifiSignal?: number | null;
    adbState?: string;
  };
};

/** Below this, video over Wi-Fi commonly stalls. */
export const weakWifi = (d: Device) => d.state.status !== "offline" && d.state.wifiSignal != null && d.state.wifiSignal < -75;

export type DeviceAction = {
  key: string;
  id: string;
  adapter: string;
  label: string;
  description: string;
  disruptive?: boolean;
  args?: Record<string, string>;
};

export type ActionResult = { ok: boolean; message: string; output?: string; contentType?: string };
export type DeviceEvent = { id: string; at: string; deviceId?: string; level: "info" | "warn" | "error"; type: string; message: string };
export type Summary = {
  total: number;
  byStatus: Record<DeviceStatus, number>;
  byPlatform: Record<string, number>;
  casting: number;
  lastSweep: string | null;
};
export type Discovered = { name: string; model?: string; ip: string; castId?: string; instance: string; deviceId: string | null };

export const PLATFORM_LABEL: Record<Platform, string> = {
  chromecast: "Chromecast",
  "android-tv": "Android / Google TV",
  "samsung-tizen": "Samsung Tizen",
  "lg-webos": "LG webOS",
  philips: "Philips",
  generic: "Other",
};
export const KIND_LABEL: Record<DeviceKind, string> = { tv: "TV", "cast-dongle": "Cast dongle", stb: "Set-top box" };
export const STATUS_LABEL: Record<DeviceStatus, string> = { online: "Online", degraded: "Needs attention", offline: "Offline", unknown: "Not checked" };

export class DmError extends Error {
  constructor(message: string, readonly status: number, readonly body?: unknown) {
    super(message);
  }
}

/** Calls device-manager through the backend's admin-only /api/dm pass-through. */
export async function dm<T>(token: string, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${backendUrl}/api/dm${path}`, {
      method: init?.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new DmError("Can't reach the server.", 0);
  }
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => undefined);
  // 422 from an action is a normal "it didn't work, here's why" result, not an error.
  if (res.ok || (res.status === 422 && body && typeof body === "object" && "ok" in body)) return body as T;
  const message = body && typeof body === "object" && "message" in body ? String((body as { message: unknown }).message) : `HTTP ${res.status}`;
  throw new DmError(res.status === 502 ? "The device manager service isn't running on this server." : message, res.status, body);
}

/** Polls the inventory and summary; the service sweeps devices itself every 30 s. */
export function useDevices(token: string | null, intervalMs = 15_000) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(async () => {
    if (!token) return;
    try {
      const [d, s] = await Promise.all([dm<Device[]>(token, "/devices"), dm<Summary>(token, "/summary")]);
      setDevices(d);
      setSummary(s);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoaded(true);
    }
  }, [token]);

  useEffect(() => {
    reload();
    const id = setInterval(reload, intervalMs);
    return () => clearInterval(id);
  }, [reload, intervalMs]);

  return { devices, summary, error, loaded, reload };
}

export function timeAgo(iso?: string | null): string {
  if (!iso) return "never";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
