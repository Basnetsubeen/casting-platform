import type { Adapter, Charge, ChargeResult, Emit, LinkState, PmsEventBody, PmsGuest, PmsStatus } from "../types.js";

export type OhipConfig = { gatewayUrl: string; clientId: string; clientSecret: string; appKey: string; hotelId: string; pollSec: number; transactionCode?: string; cashierId?: string };

// Everything Oracle-specific lives here; confirm against the OHIP sandbox and fix in this block only.
export const endpoints = {
  token: (c: OhipConfig) => `${base(c)}/oauth/v1/tokens`,
  charges: (c: OhipConfig, reservationId: string) =>
    `${base(c)}/csh/v1/hotels/${encodeURIComponent(c.hotelId)}/reservations/${encodeURIComponent(reservationId)}/charges`,
  inHouse: (c: OhipConfig, offset: number) =>
    `${base(c)}/rsv/v1/hotels/${encodeURIComponent(c.hotelId)}/reservations?reservationStatus=InHouse&limit=${PAGE}&offset=${offset}`,
};
const PAGE = 100;
const MAX_PAGES = 50;
const base = (c: OhipConfig) => c.gatewayUrl.replace(/\/+$/, "");

type Checkin = Extract<PmsEventBody, { type: "checkIn" }>;
type Page = { guests: Checkin[]; count: number; more: boolean };

// OHIP response -> check-ins. `count` is the raw page size (pre-dedupe) used for paging.
export function mapReservations(body: any, offset: number): Page {
  let list: any[];
  if (Array.isArray(body?.reservations?.reservationInfo)) list = body.reservations.reservationInfo;
  else if (body?.totalResults === 0) list = []; // explicit empty hotel
  else throw new OhipError("OHIP returned an unreadable reservations response"); // never fake an empty snapshot
  const day = (s: unknown) => (typeof s === "string" && s ? s.slice(0, 10) : null);
  const guests: Checkin[] = [];
  for (const r of list) {
    const room = r?.roomStay?.roomId;
    if (!room) continue;
    const ids: any[] = r.reservationIdList ?? [];
    const g = r.reservationGuest ?? {};
    const guest: PmsGuest = { title: g.namePrefix ?? null, firstName: g.givenName ?? null, lastName: g.surname ?? "", language: g.language ?? null, vip: g.vip?.vipCode ?? null };
    guests.push({ type: "checkIn", room: String(room), reservationId: String((ids.find((i) => i.type === "Reservation") ?? ids[0])?.id ?? ""), guest, arrival: day(r.roomStay.arrivalDate), departure: day(r.roomStay.departureDate) });
  }
  const more = typeof body?.hasMore === "boolean" ? body.hasMore : typeof body?.totalResults === "number" ? offset + list.length < body.totalResults : list.length >= PAGE;
  return { guests, count: list.length, more: more && list.length > 0 };
}

class OhipError extends Error {}
type Tok = { value: string; expiresAt: number };

class Client {
  private tok: Tok | null = null;
  constructor(private cfg: OhipConfig, private f: typeof fetch, private now: () => number) {}

  private async call(url: string, init: RequestInit, what: string, abort?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(15000);
    let r: Response;
    try {
      r = await this.f(url, { ...init, signal: abort ? AbortSignal.any([timeout, abort]) : timeout });
    } catch {
      throw new OhipError(`Cannot reach OHIP at ${new URL(base(this.cfg)).host}`);
    }
    if (!r.ok) throw Object.assign(new OhipError(r.status === 401 && what === "token" ? "OHIP rejected the client ID or secret" : `OHIP returned ${r.status} for ${what}`), { status: r.status });
    return r;
  }

  private async token(abort?: AbortSignal): Promise<string> {
    if (this.tok && this.now() < this.tok.expiresAt - 60000) return this.tok.value;
    const c = this.cfg;
    const r = await this.call(endpoints.token(c), {
      method: "POST",
      headers: { "x-app-key": c.appKey, "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64") },
      body: "grant_type=client_credentials",
    }, "token", abort);
    const b: any = await r.json().catch(() => null);
    if (!b?.access_token) throw new OhipError("OHIP returned no access token");
    this.tok = { value: b.access_token, expiresAt: this.now() + (Number(b.expires_in) || 0) * 1000 };
    return b.access_token;
  }

  ready(abort?: AbortSignal): Promise<unknown> { return this.token(abort); }

  /** One attempt. Only a failed sign-in or a refusal proves the charge isn't on the bill. */
  async charge(c: Charge): Promise<ChargeResult> {
    if (!this.cfg.transactionCode) return { result: "unsent", message: "Enter a transaction code under Property system" };
    if (!c.reservationId) return { result: "refused", message: "This room has no reservation number" };
    for (let attempt = 0; ; attempt++) {
      let t: string;
      try { t = await this.token(); } catch (e) { return { result: "unsent", message: e instanceof OhipError ? e.message : "OHIP sign-in failed" }; }
      try {
        await this.call(endpoints.charges(this.cfg, c.reservationId), {
          method: "POST", headers: { Authorization: `Bearer ${t}`, "x-app-key": this.cfg.appKey, "x-hotelid": this.cfg.hotelId, "Content-Type": "application/json" }, body: JSON.stringify(chargeBody(this.cfg, c)),
        }, "charge");
        return { result: "posted" };
      } catch (e) {
        const status = (e as { status?: number }).status ?? 0;
        if (status === 401 && attempt === 0) { this.tok = null; continue; }
        if (status === 429 || status === 401) return { result: "unsent", message: (e as Error).message };
        return status >= 400 && status < 500 ? { result: "refused", message: (e as Error).message } : { result: "unsure", message: (e as Error).message };
      }
    }
  }

  async page(offset: number, abort?: AbortSignal): Promise<Page> {
    for (let attempt = 0; ; attempt++) {
      const t = await this.token(abort);
      try {
        const r = await this.call(endpoints.inHouse(this.cfg, offset), { headers: { Authorization: `Bearer ${t}`, "x-app-key": this.cfg.appKey, "x-hotelid": this.cfg.hotelId } }, "reservations", abort);
        return mapReservations(await r.json().catch(() => { throw new OhipError("OHIP returned an unreadable reservations response"); }), offset);
      } catch (e) {
        if (attempt === 0 && (e as any).status === 401) { this.tok = null; continue; }
        throw e;
      }
    }
  }
}

const chargeBody = (cfg: OhipConfig, c: Charge) => ({
  criteria: {
    hotelId: cfg.hotelId,
    reservationId: { type: "Reservation", id: c.reservationId },
    charges: [{ transactionCode: cfg.transactionCode, price: { amount: c.amountCents / 100, currencyCode: c.currency }, postingQuantity: 1, postingRemark: c.text, postingReference: `WIFI-${c.number}` }],
    ...(cfg.cashierId ? { cashierId: Number(cfg.cashierId) || cfg.cashierId } : {}),
  },
});

export class OhipAdapter implements Adapter {
  private state: LinkState = "off";
  private message: string | null = null;
  private lastEventAt: string | null = null;
  private lastResyncAt: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private ctl: AbortController | null = null;
  private running = false;
  private stopped = false;
  private readonly client: Client;
  private readonly f: typeof fetch;
  private readonly now: () => number;

  constructor(private cfg: OhipConfig, private emit: Emit, opts: { fetch?: typeof fetch; now?: () => number } = {}) {
    this.f = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.client = new Client(cfg, this.f, this.now);
  }

  start(): void {
    if (this.ctl) return;
    this.stopped = false;
    this.ctl = new AbortController();
    this.state = "connecting";
    void this.tick();
  }

  async stop(): Promise<void> {
    this.ctl?.abort();
    this.ctl = null;
    this.stopped = true;
    this.running = false; // an aborted poll must not block a restart
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.state = "off";
    this.message = null;
  }

  status(): Omit<PmsStatus, "adapter"> {
    return { state: this.state, message: this.message, lastEventAt: this.lastEventAt, lastResyncAt: this.lastResyncAt };
  }

  charge(c: Charge): Promise<ChargeResult> {
    return this.client.charge(c);
  }

  resync(): void {
    if (this.ctl) void this.poll();
  }

  private async tick(): Promise<void> {
    await this.poll();
    if (this.ctl && !this.timer) this.timer = setTimeout(() => { this.timer = null; void this.tick(); }, this.cfg.pollSec * 1000);
  }

  // One snapshot. Public so tests (and resync) can await it; never throws, never overlaps.
  async poll(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const ctl = this.ctl;
    const client = this.client;
    const live = () => this.ctl === ctl && !this.stopped;
    const emit = (e: PmsEventBody) => { if (!live()) return; try { this.emit(e); } catch { /* a bad consumer must not stop polling */ } };
    try {
      try { await client.ready(ctl?.signal); } catch (e) { return this.fail(e, live()); }
      emit({ type: "resyncStart" });
      const seen = new Set<string>();
      try {
        for (let n = 0, offset = 0; live(); n++) {
          if (n >= MAX_PAGES) throw new OhipError("OHIP kept returning more pages");
          const p = await client.page(offset, ctl?.signal);
          if (!live()) break;
          for (const g of p.guests) {
            if (seen.has(g.room)) continue; // sharers: first one wins
            seen.add(g.room);
            emit(g);
            this.lastEventAt = new Date().toISOString();
          }
          if (!p.more) break;
          offset += p.count;
        }
      } catch (e) {
        emit({ type: "resyncEnd", complete: false });
        return this.fail(e, live());
      }
      if (!live()) return;
      emit({ type: "resyncEnd", complete: true });
      this.state = "connected"; this.message = null; this.lastResyncAt = new Date().toISOString();
    } finally {
      if (this.ctl === ctl) this.running = false;
    }
  }

  private fail(e: unknown, live: boolean): void {
    if (!live) return;
    this.state = "error";
    this.message = e instanceof OhipError ? e.message : "OHIP poll failed";
  }
}

export async function testOhip(cfg: OhipConfig, f: typeof fetch = fetch): Promise<{ ok: boolean; message: string }> {
  try {
    const p = await new Client(cfg, f, Date.now).page(0);
    return { ok: true, message: `Connected to OHIP, ${p.guests.length} guests in house` };
  } catch (e) {
    return { ok: false, message: e instanceof OhipError ? e.message : "OHIP test failed" };
  }
}
