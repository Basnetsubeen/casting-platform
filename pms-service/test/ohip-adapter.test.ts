import { describe, expect, it } from "vitest";
import { OhipAdapter, testOhip, type OhipConfig } from "../src/ohip/adapter.js";
import type { PmsEventBody } from "../src/types.js";

const cfg: OhipConfig = { gatewayUrl: "https://gw.example.com/", clientId: "id", clientSecret: "SECRET", appKey: "key", hotelId: "H1", pollSec: 60 };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const res = (room: string, id = "r" + room) => ({
  reservationIdList: [{ type: "Confirmation", id: "c" + id }, { type: "Reservation", id }],
  roomStay: { roomId: room, arrivalDate: "2026-12-01T00:00:00", departureDate: "2026-12-05" },
  reservationGuest: { namePrefix: "Mr", givenName: "A", surname: "B" + room, language: "en", vip: { vipCode: "1" } },
});
const page = (rooms: string[], hasMore: boolean) => json({ reservations: { reservationInfo: rooms.map((r) => res(r)) }, hasMore });

function setup(handler: (url: string, init: RequestInit) => Response | Promise<Response>, now = () => 0) {
  const events: PmsEventBody[] = [];
  const urls: string[] = [];
  const fetchStub = (async (u: string, init: RequestInit) => { urls.push(u); return handler(u, init); }) as unknown as typeof fetch;
  const a = new OhipAdapter(cfg, (e) => events.push(e), { fetch: fetchStub, now });
  return { a, events, urls };
}
const token = () => json({ access_token: "tok", expires_in: 3600 });

describe("OhipAdapter", () => {
  it("polls in-house reservations into a complete snapshot", async () => {
    const { a, events, urls } = setup((u, init) => {
      if (u.endsWith("/oauth/v1/tokens")) return token();
      expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
      return u.includes("offset=0") ? page(["101", "102"], true) : page(["103"], false);
    });
    await a.poll();
    expect(events.map((e) => e.type)).toEqual(["resyncStart", "checkIn", "checkIn", "checkIn", "resyncEnd"]);
    expect(events[1]).toMatchObject({ room: "101", reservationId: "r101", arrival: "2026-12-01", departure: "2026-12-05", guest: { lastName: "B101", vip: "1", title: "Mr" } });
    expect(events[4]).toEqual({ type: "resyncEnd", complete: true });
    expect(urls[0]).toBe("https://gw.example.com/oauth/v1/tokens");
    expect(a.status().state).toBe("connected");
  });

  it("marks the snapshot incomplete when a page fails", async () => {
    const { a, events } = setup((u) => {
      if (u.endsWith("/oauth/v1/tokens")) return token();
      return u.includes("offset=0") ? page(["101"], true) : json({}, 500);
    });
    await a.poll();
    expect(events.at(-1)).toEqual({ type: "resyncEnd", complete: false });
    expect(a.status()).toMatchObject({ state: "error", message: expect.stringContaining("500") });
  });

  it("reuses the token until it nearly expires", async () => {
    let t = 0, tokens = 0;
    const { a } = setup((u) => {
      if (u.endsWith("/oauth/v1/tokens")) { tokens++; return token(); }
      return page(["101"], false);
    }, () => t);
    await a.poll(); await a.poll();
    expect(tokens).toBe(1);
    t = (3600 - 61) * 1000;
    await a.poll();
    expect(tokens).toBe(1);
    t = (3600 - 60) * 1000;
    await a.poll();
    expect(tokens).toBe(2);
  });

  it("emits nothing when the token fails", async () => {
    const { a, events } = setup(() => json({}, 401));
    await a.poll();
    expect(events).toEqual([]);
    expect(a.status()).toMatchObject({ state: "error", message: "OHIP rejected the client ID or secret" });
  });

  it("retries a 401 page once with a fresh token, then fails", async () => {
    let tokens = 0, calls = 0;
    const { a, events } = setup((u) => {
      if (u.endsWith("/oauth/v1/tokens")) { tokens++; return token(); }
      return ++calls === 1 ? json({}, 401) : page(["101"], false);
    });
    await a.poll();
    expect(tokens).toBe(2);
    expect(events.at(-1)).toEqual({ type: "resyncEnd", complete: true });
    const b = setup((u) => (u.endsWith("/oauth/v1/tokens") ? token() : json({}, 401)));
    await b.a.poll();
    expect(b.events.at(-1)).toEqual({ type: "resyncEnd", complete: false });
  });

  it("keeps the first of two reservations in one room and skips roomless ones", async () => {
    const { a, events } = setup((u) => u.endsWith("/tokens") ? token() : json({ reservations: { reservationInfo: [res("101", "a"), res("101", "b"), { roomStay: {} }] }, hasMore: false }));
    await a.poll();
    expect(events.filter((e) => e.type === "checkIn")).toHaveLength(1);
  });

  it("reports network failures without leaking secrets", async () => {
    const { a } = setup(() => { throw new Error("boom SECRET"); });
    await a.poll();
    expect(a.status().message).toBe("Cannot reach OHIP at gw.example.com");
  });
});

describe("testOhip", () => {
  it("reports a bad secret", async () => {
    const r = await testOhip(cfg, (async () => json({}, 401)) as unknown as typeof fetch);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("client ID or secret");
  });
  it("counts guests", async () => {
    const r = await testOhip(cfg, (async (u: string) => (u.endsWith("/tokens") ? token() : page(["1", "2"], false))) as unknown as typeof fetch);
    expect(r).toEqual({ ok: true, message: "Connected to OHIP, 2 guests in house" });
  });
});
