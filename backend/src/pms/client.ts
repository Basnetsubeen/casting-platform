import { Agent, fetch } from "undici";
import type { PmsEventBody } from "./types.js";

// Copied from pms-service (the two packages don't share code).
export type FiasConfig = { mode: "connect" | "listen"; host: string; port: number; keepAliveSec: number; charset: "utf-8" | "windows-1252"; guestBill?: boolean; roomStatus?: boolean };
export type OhipConfig = { gatewayUrl: string; clientId: string; clientSecret: string; appKey: string; hotelId: string; pollSec: number; transactionCode?: string; cashierId?: string };
export type PmsConfig = { adapter: "none" } | { adapter: "fias"; fias: FiasConfig } | { adapter: "ohip"; ohip: OhipConfig };
export type PmsStatus = {
  adapter: "none" | "fias" | "ohip";
  state: "off" | "connecting" | "connected" | "error";
  message: string | null;
  lastEventAt: string | null;
  lastResyncAt: string | null;
};
export type PmsEvent = PmsEventBody & { seq: number; at: string };
/** `unsent` surely never reached the bill and may be tried again. `unsure` may have. */
export type ChargeResult = { result: "posted" | "refused" | "unsent" | "unsure"; message?: string };
export type BillItem = { day: string | null; text: string; amountCents: number };
export type BillResult = { result: "ok"; items: BillItem[]; balanceCents: number; currency: string | null; more: boolean } | { result: "refused" | "unsent"; message?: string };
/** `accepted` only means the PMS started it. The guest has left when a check-out event arrives. */
export type CheckOutResult = { result: "accepted" | "unsent" | "unsure"; message?: string } | { result: "refused"; reason: "balance" | "date" | "unpaid" | "other"; message?: string };
export type Stay = { room: string; reservationId: string };
export type ChargeRequest = { number: number; room: string; reservationId: string | null; amountCents: number; currency: string; text: string };
export type TestResult = { ok: boolean; message: string };

/** pms-service answered with an error status (it is reachable). */
export class PmsServiceError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface PmsClient {
  putConfig(c: PmsConfig): Promise<void>;
  status(): Promise<PmsStatus>;
  /** `hw`: pms-service's highest sequence; below our saved one means its outbox was reset. */
  events(after: number): Promise<{ events: PmsEvent[]; hw: number }>;
  ack(seq: number): Promise<void>;
  test(c: PmsConfig): Promise<TestResult>;
  resync(): Promise<void>;
  charge(c: ChargeRequest): Promise<ChargeResult>;
  bill(s: Stay): Promise<BillResult>;
  checkOut(s: Stay & { balanceCents: number }): Promise<CheckOutResult>;
  /** Whether it was sent. A PMS doesn't answer this. */
  roomStatus(s: { room: string; code: number; by: string }): Promise<boolean>;
}

/** Talks to pms-service over its Unix socket, like HttpPortalClient; `url` is for development. */
export class HttpPmsClient implements PmsClient {
  private agent: Agent | null = null;
  private readonly base: string;

  constructor(private readonly target: { socketPath: string; url?: string }) {
    this.base = target.url?.replace(/\/$/, "") || "http://localhost";
  }

  private async call(path: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}) {
    if (!this.target.url) this.agent ??= new Agent({ connect: { socketPath: this.target.socketPath } });
    const res = await fetch(`${this.base}${path}`, {
      method: init.method ?? "GET",
      headers: init.body === undefined ? undefined : { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      dispatcher: this.target.url ? undefined : this.agent!,
      signal: AbortSignal.timeout(init.timeoutMs ?? 10_000),
    });
    const text = await res.text();
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (res.status >= 400) throw new PmsServiceError(res.status, String(body.message ?? `pms-service error ${res.status}`));
    return body;
  }

  async putConfig(c: PmsConfig) {
    await this.call("/config", { method: "PUT", body: c });
  }

  async status() {
    return (await this.call("/status")) as unknown as PmsStatus;
  }

  async events(after: number) {
    const body = await this.call(`/events?after=${after}`);
    return { events: (body.events as PmsEvent[]) ?? [], hw: typeof body.hw === "number" ? body.hw : Infinity };
  }

  async ack(seq: number) {
    await this.call("/ack", { method: "POST", body: { seq } });
  }

  async test(c: PmsConfig) {
    // A listening FIAS test waits up to 30 s for IFC to connect.
    try {
      return (await this.call("/test", { method: "POST", body: c, timeoutMs: 40_000 })) as unknown as TestResult;
    } catch (err) {
      if (err instanceof PmsServiceError && err.status === 400) return { ok: false, message: err.message };
      throw err;
    }
  }

  async charge(c: ChargeRequest) {
    // Longer than the service waits for the PMS, so its own answer arrives first.
    return (await this.call("/charge", { method: "POST", body: c, timeoutMs: 40_000 })) as unknown as ChargeResult;
  }

  async bill(s: Stay) {
    return (await this.call("/bill", { method: "POST", body: s, timeoutMs: 40_000 })) as unknown as BillResult;
  }

  async checkOut(s: Stay & { balanceCents: number }) {
    // Longer than both answers OHIP needs, so "unsure" comes from the service and not from us giving up.
    return (await this.call("/check-out", { method: "POST", body: s, timeoutMs: 70_000 })) as unknown as CheckOutResult;
  }

  async roomStatus(s: { room: string; code: number; by: string }) {
    return (await this.call("/room-status", { method: "POST", body: s })).sent === true;
  }

  async resync() {
    await this.call("/resync", { method: "POST" });
  }

  async close() {
    await this.agent?.close();
  }
}
