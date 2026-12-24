import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it } from "vitest";
import { report } from "../src/fleet/report.js";
import { registerFleet } from "../src/fleet/routes.js";
import { searchUptime, summarizeUptime, uptime, uptimeSample, type Uptime } from "../src/fleet/uptime.js";
import { bearer, buildTestApp } from "./helpers.js";

const now = Date.parse("2026-12-20T15:00:00Z"), blank = () => searchUptime.parse({});
const item = (id: string, name: string, percent: number | null, kind: "service" | "equipment" = "service", target = 99.5) =>
  ({ id, name, kind, target, percent, met: percent === null ? null : percent >= target, checked: 100, downMinutes: percent === null ? 0 : (100 - percent) * 432, allowedMinutes: 216, days: [] });
const gear = (...states: string[]) => states.map((status, i) => ({ id: "g" + i, name: "Switch " + i, status }));
const sample = (items: ReturnType<typeof item>[], equipment: ReturnType<typeof gear> | null = []) => uptimeSample(items, equipment, now);
const hotel = (id: string, value: unknown, received: Date | null = new Date(now)) => ({ id, name: "Hotel " + id, brand: null, region: "East", received, sample: value });

describe("availability across hotels", () => {
  it("sends the worst parts and counts, and never an address used as a name", () => {
    const many = Array.from({ length: 30 }, (_, i) => item("s" + i, "Service " + i, 90 + i / 10));
    expect(sample(many)).toMatchObject({ known: 30, missed: 30 });
    expect(sample(many).worst).toHaveLength(8);
    const s = sample([item("x", "10.4.0.9", 80, "equipment"), item("ok", "Casting", 100), item("n", "Guide", null)], gear("online", "offline", "unknown"));
    expect(s).toMatchObject({ known: 2, missed: 1, unknown: 1, equipment: { total: 3, offline: 1, unknown: 1 }, worst: [{ id: "equipment", name: "Switch or access point", percent: 80 }] });
    expect(sample([], null).equipment).toBeNull();
    expect(uptime.safeParse({ ...s, address: "10.4.0.9" }).success).toBe(false);
    const base = { version: 1, captured: new Date(now).toISOString(), rooms: [], devices: [], controls: [] };
    expect(report.safeParse({ ...base, uptime: s }).success).toBe(true);
  });
  it("puts hotels to look at first, and never counts a silent hotel as fine or as failing", () => {
    const r = summarizeUptime([
      hotel("good", sample([item("casting-proxy", "Casting", 100)], gear("online"))),
      hotel("bad", sample([item("casting-proxy", "Casting", 97), item("iptv", "IPTV", 98)], gear("online", "offline"))),
      hotel("poor", sample([item("casting-proxy", "Casting", 99)])),
      hotel("late", sample([item("casting-proxy", "Casting", 10)], gear("offline")), new Date(now - 600_000)),
      hotel("new", undefined, null),
      hotel("blind", sample([item("casting-proxy", "Casting", null)])),
    ], blank(), now);
    expect(r).toMatchObject({ hotels: 6, reporting: 4, missing: 2, missed: 2, down: 1, met: 1, equipment: { total: 3, offline: 1, unknown: 0 } });
    expect(r.rows.map((x) => x.id).slice(0, 2)).toEqual(["bad", "poor"]);
    expect(r.rows.find((x) => x.id === "late")).toMatchObject({ flag: "missing", known: null });
    expect(r.rows.find((x) => x.id === "blind")).toMatchObject({ flag: "unchecked" });
    // The same service failing at several hotels points at the service, not the hotel.
    expect(r.common).toEqual([{ name: "Casting", hotels: 2 }, { name: "IPTV", hotels: 1 }]);
    expect(summarizeUptime([hotel("good", sample([item("a", "A", 100)])), hotel("late", undefined, null)], searchUptime.parse({ filter: "missing" }), now)).toMatchObject({ total: 1, hotels: 2 });
  });
});

const url = process.env.FLEET_SCOPE_TEST_URL;
describe.skipIf(!url)("availability with a database", () => {
  const db = new PrismaClient({ datasourceUrl: url });
  afterAll(() => db.$disconnect());
  it("takes the report from a hotel and refuses staff without fleet access", async () => {
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
    const headers = bearer((await tokenFor("ADMINISTRATOR")).token), id = "uptime-" + Date.now(), path = "/api/fleet/uptime?q=" + id;
    try {
      const { key } = (await app.inject({ method: "POST", url: "/api/fleet/hotels", headers, payload: { id, name: "Uptime", region: "East" } })).json();
      const at = Date.now(), body: Uptime = uptimeSample([item("casting-proxy", "Casting", 97)], gear("offline"), at);
      const sent = await app.inject({ method: "POST", url: "/api/fleet/report/" + id, headers: bearer(key), payload: { version: 1, captured: new Date(at).toISOString(), rooms: [], devices: [], controls: [], uptime: body } });
      expect(sent.statusCode).toBe(204);
      expect(sent.headers["x-fleet-uptime"]).toBe("1");
      expect((await app.inject({ url: path, headers })).json()).toMatchObject({ hotels: 1, missed: 1, down: 1, rows: [{ worst: [{ name: "Casting", percent: 97 }] }] });
      expect((await app.inject({ url: path })).statusCode).toBe(401);
      expect((await app.inject({ url: path, headers: bearer((await tokenFor("CONTENT_EDITOR")).token) })).statusCode).toBe(403);
    } finally { await db.fleetHotel.deleteMany({ where: { id } }); await app.close(); }
  });
});
