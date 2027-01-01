import { Agent, fetch } from "undici";
import type { AccessSetup, AccessStatus, DeviceCertificate } from "./room-wifi.js";

/** One signed-in device as portal-service applies it. */
export type AllowEntry = { mac: string; ip: string; downKbps: number; upKbps: number };
export type DeviceCounters = { mac: string; ip: string; down: number; up: number };

export class TemporaryPortalError extends Error {}

export interface PortalClient {
  /** `blocked` matters on guest networks without sign-in, where nobody is on the list. */
  putAllowlist(entries: AllowEntry[], blocked?: string[]): Promise<void>;
  /** Cumulative bytes per shaped device since its class was created. */
  counters(): Promise<DeviceCounters[]>;
  /** MAC for a guest IP, or null when portal-service doesn't know it. */
  guestLeases?(): Promise<Map<string, string>>;
  lookup(ip: string): Promise<string | null>;
  /** Guest-subnet IP a MAC holds now, or null. Older portal-service builds don't answer it. */
  ipOf?(mac: string): Promise<string | null>;
  health(): Promise<{ ok: boolean; applied: boolean }>;
  /** Which devices may join the Wi-Fi and the switches. Older portal-service builds don't have it. */
  putAccess?(setup: AccessSetup): Promise<void>;
  certify?(name: string, days?: number): Promise<DeviceCertificate>;
  access?(after?: number, wait?: number): Promise<AccessStatus>;
}

export interface PortalTarget {
  /** Unix socket of the host-native portal-service (appliance). */
  socketPath: string;
  /** Optional TCP base URL, used in development where a host socket can't be bind-mounted. */
  url?: string;
}

/** Talks to portal-service the same way device-routes.ts talks to device-manager. */
export class HttpPortalClient implements PortalClient {
  private agent: Agent | null = null;
  private readonly base: string;

  constructor(private readonly target: PortalTarget) {
    this.base = target.url?.replace(/\/$/, "") || "http://localhost";
  }

  private async call(path: string, init: { method?: string; body?: unknown } = {}) {
    if (!this.target.url) this.agent ??= new Agent({ connect: { socketPath: this.target.socketPath } });
    const res = await fetch(`${this.base}${path}`, {
      method: init.method ?? "GET",
      headers: init.body === undefined ? undefined : { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      dispatcher: this.target.url ? undefined : this.agent!,
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    return { status: res.status, body };
  }

  async putAllowlist(entries: AllowEntry[], blocked: string[] = []) {
    const { status, body } = await this.call("/allowlist", { method: "PUT", body: { entries, blocked } });
    if ([502,503,504].includes(status)) throw new TemporaryPortalError("Portal temporarily unavailable");
    if (status !== 204) throw new Error(`portal-service refused the allowlist (${status}): ${String(body.message ?? "")}`);
  }

  async counters() {
    const { status, body } = await this.call("/counters");
    if (status !== 200) throw new Error(`portal-service counters failed (${status})`);
    return (body.devices as DeviceCounters[]) ?? [];
  }

  async guestLeases() {
    const { status, body } = await this.call("/guest-leases");
    if (status !== 200 || !Array.isArray(body.leases)) throw Error("Guest leases unavailable");
    return new Map<string, string>(body.leases);
  }

  async lookup(ip: string) {
    const { status, body } = await this.call(`/lookup?ip=${encodeURIComponent(ip)}`);
    if (status === 404) return null;
    if (status !== 200) throw new Error(`portal-service lookup failed (${status})`);
    return String(body.mac);
  }

  async ipOf(mac: string) {
    const { status, body } = await this.call(`/lookup?mac=${encodeURIComponent(mac)}`);
    if (status === 404 || status === 400) return null;
    if (status !== 200) throw new Error(`portal-service lookup failed (${status})`);
    return String(body.ip);
  }
  async putAccess(setup: AccessSetup) {
    const { status, body } = await this.call("/access", { method: "PUT", body: setup });
    if (status !== 204) throw new Error(`portal-service refused device access (${status}): ${String(body.message ?? "")}`);
  }
  async certify(name: string, days?: number) {
    const { status, body } = await this.call("/access/certificate", { method: "POST", body: { name, days } });
    if (status !== 200) throw new Error(`portal-service made no certificate (${status})`);
    return body as DeviceCertificate;
  }
  async access(after = 0, wait = 0) {
    const { status, body } = await this.call(`/access?after=${after}&wait=${wait}`);
    if (status !== 200) throw new Error(`portal-service device access failed (${status})`);
    return body as unknown as AccessStatus;
  }
  async health() {
    const { body } = await this.call("/health");
    return { ok: body.ok === true, applied: body.applied === true };
  }

  async close() {
    await this.agent?.close();
  }
}
