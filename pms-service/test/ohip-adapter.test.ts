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

describe("room status from housekeeping", () => {
  const seen: unknown[] = [];
  const hotel = (answer: () => Response) => setup((u, init) => {
    if (u.endsWith("/oauth/v1/tokens")) return token();
    if (init.method === "PUT") { seen.push([u, JSON.parse(String(init.body)), (init.headers as Record<string, string>)["x-hotelid"]]); return answer(); }
    return page(["0101"], false);
  });
  it("goes to Oracle in its words, with the room written its way", async () => {
    seen.length = 0;
    const { a } = hotel(() => json({}));
    await a.poll();
    expect(await a.roomStatus({ room: "101", code: 2, by: "Mia" })).toBe(true);
    for (const code of [3, 5] as const) await a.roomStatus({ room: "102", code, by: "Mia" });
    const url = "https://gw.example.com/hsk/v1/hotels/H1/rooms/status";
    expect(seen).toEqual([["0101", "Dirty"], ["102", "Clean"], ["102", "Inspected"]].map(([roomId, housekeepingRoomStatus]) => [url, { roomList: [{ roomId }], housekeepingRoomStatus }, "H1"]));
  });
  it("is tried again after an outage, a full queue or an old sign-in, and not after a refusal, which is shown", async () => {
    let status = 503; seen.length = 0;
    const { a } = hotel(() => json({}, status));
    await a.poll();
    const send = () => a.roomStatus({ room: "9", code: 1, by: "" });
    expect(await send()).toBe(false);
    status = 429; expect(await send()).toBe(false);
    seen.length = 0; status = 401; expect(await send()).toBe(false); expect(seen).toHaveLength(2);
    expect(a.status().message).toBeNull();
    status = 404; expect(await send()).toBe(true);
    await a.poll();
    expect(a.status()).toMatchObject({ state: "connected", message: "Oracle refused the status of room 9 (404)" });
    status = 200; expect(await send()).toBe(true);
    expect(a.status().message).toBeNull();
    const locked = setup(() => json({}, 400));
    expect(await locked.a.roomStatus({ room: "9", code: 1, by: "" })).toBe(false);
  });
});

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

describe("OhipAdapter safety", () => {
  const tokenOr = (u: string, h: () => Response | Promise<Response>) => (u.endsWith("/tokens") ? token() : h());

  it("treats an unexpected body as incomplete, not as an empty hotel", async () => {
    const { a, events } = setup((u) => tokenOr(u, () => json({})));
    await a.poll();
    expect(events.at(-1)).toEqual({ type: "resyncEnd", complete: false });
    expect(a.status().state).toBe("error");
  });

  it("accepts an explicit empty hotel as a complete snapshot", async () => {
    const { a, events } = setup((u) => tokenOr(u, () => json({ totalResults: 0 })));
    await a.poll();
    expect(events.map((e) => e.type)).toEqual(["resyncStart", "resyncEnd"]);
    expect(events[1]).toEqual({ type: "resyncEnd", complete: true });
  });

  it("fetches the next page when a full page has no paging fields", async () => {
    const full = Array.from({ length: 100 }, (_, i) => "R" + i);
    const { a, events, urls } = setup((u) => tokenOr(u, () => (u.includes("offset=0") ? page(full, undefined as unknown as boolean) : page(["X"], false))));
    await a.poll();
    expect(urls.some((u) => u.includes("offset=100"))).toBe(true);
    expect(events.filter((e) => e.type === "checkIn")).toHaveLength(101);
  });

  it("gives up with complete:false when hasMore never clears", async () => {
    const { a, events } = setup((u) => tokenOr(u, () => page(["1"], true)));
    await a.poll();
    expect(events.at(-1)).toEqual({ type: "resyncEnd", complete: false });
    expect(a.status().message).toBe("OHIP kept returning more pages");
  });

  it("emits nothing after stop(), and start() runs a fresh poll", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let first = true;
    const { a, events } = setup(async (u) => {
      if (u.endsWith("/tokens")) return token();
      if (first) { first = false; await gate; return page(["old"], false); }
      return page(["new"], false);
    });
    a.start();
    await new Promise((r) => setTimeout(r, 5));
    await a.stop();
    const n = events.length;
    release();
    await new Promise((r) => setTimeout(r, 5));
    expect(events.length).toBe(n);
    a.start();
    await new Promise((r) => setTimeout(r, 10));
    expect(events.some((e) => e.type === "checkIn" && e.room === "new")).toBe(true);
    expect(events.some((e) => e.type === "checkIn" && e.room === "old")).toBe(false);
    await a.stop();
  });

  it("survives a throwing emit", async () => {
    const a = new OhipAdapter(cfg, () => { throw new Error("x"); }, { fetch: (async (u: string) => tokenOr(u, () => page(["1"], false))) as unknown as typeof fetch });
    await expect(a.poll()).resolves.toBeUndefined();
    expect(a.status().state).toBe("connected");
  });

  it("sends the documented headers", async () => {
    const seen: Record<string, Record<string, string>> = {};
    const { a } = setup((u, init) => { seen[u.includes("/tokens") ? "token" : "rsv"] = init.headers as Record<string, string>; return tokenOr(u, () => page(["1"], false)); });
    await a.poll();
    expect(seen.token).toMatchObject({ "x-app-key": "key", "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + Buffer.from("id:SECRET").toString("base64") });
    expect(seen.rsv).toMatchObject({ "x-hotelid": "H1", "x-app-key": "key" });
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
