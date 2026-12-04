import type { Adapter, Emit, LinkState, PmsEventBody, PmsGuest, PmsStatus } from "../types.js";

export type OhipConfig = { gatewayUrl: string; clientId: string; clientSecret: string; appKey: string; hotelId: string; pollSec: number };

// Everything Oracle-specific lives here; confirm against the OHIP sandbox and fix in this block only.
export const endpoints = {
  token: (c: OhipConfig) => `${base(c)}/oauth/v1/tokens`,
  inHouse: (c: OhipConfig, offset: number) =>
    `${base(c)}/rsv/v1/hotels/${encodeURIComponent(c.hotelId)}/reservations?reservationStatus=InHouse&limit=${PAGE}&offset=${offset}`,
};
const PAGE = 100;
const base = (c: OhipConfig) => c.gatewayUrl.replace(/\/+$/, "");

type Checkin = Extract<PmsEventBody, { type: "checkIn" }>;
type Page = { guests: Checkin[]; count: number; more: boolean };

// OHIP response -> check-ins. `count` is the raw page size (pre-dedupe) used for paging.
export function mapReservations(body: any, offset: number): Page {
  const list: any[] = body?.reservations?.reservationInfo ?? [];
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
  const more = typeof body?.hasMore === "boolean" ? body.hasMore : typeof body?.totalResults === "number" ? offset + list.length < body.totalResults : false;
  return { guests, count: list.length, more: more && list.length > 0 };
}

class OhipError extends Error {}
type Tok = { value: string; expiresAt: number };

class Client {
  private tok: Tok | null = null;
  constructor(private cfg: OhipConfig, private f: typeof fetch, private now: () => number, private signal: () => AbortSignal | undefined = () => undefined) {}

  private async call(url: string, init: RequestInit, what: string): Promise<Response> {
    const timeout = AbortSignal.timeout(15000);
    let r: Response;
    const abort = this.signal();
    try {
      r = await this.f(url, { ...init, signal: abort ? AbortSignal.any([timeout, abort]) : timeout });
    } catch {
      throw new OhipError(`Cannot reach OHIP at ${new URL(base(this.cfg)).host}`);
    }
    if (!r.ok) throw Object.assign(new OhipError(r.status === 401 && what === "token" ? "OHIP rejected the client ID or secret" : `OHIP returned ${r.status} for ${what}`), { status: r.status });
    return r;
  }

  private async token(): Promise<string> {
    if (this.tok && this.now() < this.tok.expiresAt - 60000) return this.tok.value;
    const c = this.cfg;
    const r = await this.call(endpoints.token(c), {
      method: "POST",
      headers: { "x-app-key": c.appKey, "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64") },
      body: "grant_type=client_credentials",
    }, "token");
    const b: any = await r.json().catch(() => null);
    if (!b?.access_token) throw new OhipError("OHIP returned no access token");
    this.tok = { value: b.access_token, expiresAt: this.now() + (Number(b.expires_in) || 0) * 1000 };
    return b.access_token;
  }

  ready(): Promise<unknown> { return this.token(); }

  async page(offset: number): Promise<Page> {
    for (let attempt = 0; ; attempt++) {
      const t = await this.token();
      try {
        const r = await this.call(endpoints.inHouse(this.cfg, offset), { headers: { Authorization: `Bearer ${t}`, "x-app-key": this.cfg.appKey, "x-hotelid": this.cfg.hotelId } }, "reservations");
        return mapReservations(await r.json().catch(() => { throw new OhipError("OHIP returned an unreadable reservations response"); }), offset);
      } catch (e) {
        if (attempt === 0 && (e as any).status === 401) { this.tok = null; continue; }
        throw e;
      }
    }
  }
}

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
    this.client = new Client(cfg, this.f, this.now, () => this.ctl?.signal);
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
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.state = "off";
    this.message = null;
  }

  status(): Omit<PmsStatus, "adapter"> {
    return { state: this.state, message: this.message, lastEventAt: this.lastEventAt, lastResyncAt: this.lastResyncAt };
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
    const client = this.client;
    const live = () => !this.stopped;
    const emit = (e: PmsEventBody) => { if (live()) this.emit(e); };
    try {
      try { await client.ready(); } catch (e) { return this.fail(e, live()); }
      emit({ type: "resyncStart" });
      const seen = new Set<string>();
      try {
        for (let offset = 0; ; ) {
          const p = await client.page(offset);
          for (const g of p.guests) {
            if (seen.has(g.room)) continue; // sharers: first one wins
            seen.add(g.room);
            emit(g);
            if (live()) this.lastEventAt = new Date().toISOString();
          }
          if (!p.more) break;
          offset += p.count;
        }
      } catch (e) {
        emit({ type: "resyncEnd", complete: false });
        return this.fail(e, live());
      }
      emit({ type: "resyncEnd", complete: true });
      if (live()) { this.state = "connected"; this.message = null; this.lastResyncAt = new Date().toISOString(); }
    } finally {
      this.running = false;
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
