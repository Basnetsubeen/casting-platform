import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it } from "vitest";
import { causes, causesSample, summarize, type Causes, type Hotel } from "../src/fleet/causes.js";
import { registerFleet } from "../src/fleet/routes.js";
import type { Case, Findings } from "../src/investigate.js";
import { bearer, buildTestApp } from "./helpers.js";

const now = Date.parse("2026-12-25T10:00:00Z"), MIN = 60_000;
const one = (id: string, title: string, more: Partial<Case> = {}): Case => ({ id, kind: id.split(":")[0] as Case["kind"], product: "casting", level: "high", title, sure: "likely", why: ["Because 10.20.2.14 said so"], not: [], devices: ["d1"], rooms: ["214"], since: now - 5 * MIN, steps: [{ text: "Look at it." }], changes: [], explains: 3, ...more });
const found = (...cases: Case[]): Findings => ({ cases, problems: cases.reduce((n, c) => n + c.explains, 0), quiet: 0, missing: [] });
const hotel = (id: string, sample?: Causes, more: Partial<Hotel> = {}): Hotel => ({ id, name: "Hotel " + id, region: "East", simulated: false, received: new Date(now - 10_000), gateway: null, score: 100, issues: false, enrolled: true, causes: sample ?? null, ...more });
const firmware = (n: number) => one("firmware:1.56", `${n} Chromecasts on firmware 1.56 are offline`, { explains: n });

describe("what a hotel tells the hub", () => {
  it("sends titles and first steps, without addresses, reasons or rooms", () => {
    const s = causesSample(found(one("equipment:e1", "10.4.0.9 stopped answering", { product: "gateway" }), one("gear:aa:bb:cc:dd:ee:ff", "aa:bb:cc:dd:ee:ff has a fault")), now);
    expect(s.rows[0]).toEqual({ product: "gateway", level: "high", sure: "likely", title: "an address stopped answering", first: "Look at it.", since: now - 5 * MIN, explains: 3 });
    expect(JSON.stringify(s)).not.toMatch(/10\.|214|aa:bb|d1/);
  });
  it("keeps the worst twenty and says how many there are", () => {
    const s = causesSample(found(...Array.from({ length: 30 }, (_, i) => one("equipment:" + i, "Switch " + i))), now);
    expect([s.rows.length, s.total, s.problems]).toEqual([20, 30, 90]);
    expect(causes.safeParse({ ...s, guests: [] }).success).toBe(false);
  });
});

describe("what is wrong across hotels", () => {
  it("puts the same cause at several hotels on one row, and never joins what only looks alike", () => {
    const own = () => one("equipment:e1", "Floor 2 switch stopped answering", { level: "critical", explains: 9 });
    const r = summarize([hotel("a", causesSample(found(firmware(4), own()), now)), hotel("b", causesSample(found(firmware(6)), now)), hotel("c", causesSample(found(own()), now))], now);
    expect(r.causes.map((c) => [c.title, c.count, c.explains])).toEqual([["Floor 2 switch stopped answering", 1, 9], ["Floor 2 switch stopped answering", 1, 9], ["Chromecasts on firmware 1.56 are offline", 2, 10]]);
    expect(r).toMatchObject({ total: 3, reporting: 3, silent: 0, old: 0, problems: 28 });
  });
  it("names a silent hotel, and blames the hub when all went silent together", () => {
    const late = { received: new Date(now - 30 * MIN) };
    const one = summarize([hotel("a", undefined, late), hotel("b", causesSample(found(), now)), hotel("c", causesSample(found(), now))], now);
    expect(one.causes).toMatchObject([{ title: "Hotel a stopped reporting", level: "critical", count: 1 }]);
    expect(one.hotels.map((h) => [h.id, h.state])).toEqual([["a", "silent"], ["b", "ok"], ["c", "ok"]]);
    const all = summarize(["a", "b", "c"].map((id) => hotel(id, undefined, late)), now);
    expect(all.causes).toMatchObject([{ title: "Every hotel went silent together", count: 3 }]);
  });
  it("counts a hotel that sends no causes, and does not call it healthy when its report says otherwise", () => {
    const r = summarize([hotel("old", undefined, { issues: true }), hotel("stale", causesSample(found(firmware(4)), now - 60 * MIN)), hotel("new", undefined, { received: null }), hotel("gone", undefined, { enrolled: false })], now);
    expect(r).toMatchObject({ old: 2, reporting: 2, causes: [] });
    expect(r.hotels.map((h) => [h.id, h.state, h.problems])).toEqual([["old", "warn", null], ["new", "waiting", null], ["stale", "ok", null], ["gone", "revoked", null]]);
  });
  it("answers for five thousand hotels quickly and sends a bounded list", () => {
    const sample = causesSample(found(...Array.from({ length: 10 }, (_, i) => one("equipment:" + i, "Switch " + i)), firmware(3)), now), start = performance.now();
    const r = summarize(Array.from({ length: 5000 }, (_, i) => hotel("h" + i, sample)), now);
    expect(performance.now() - start).toBeLessThan(3000);
    expect([r.causes.length, r.causesTotal, r.hotels.length, r.total, r.causes[0].count, r.causes[0].hotels.length]).toEqual([60, 50_001, 1000, 5000, 5000, 12]);
  });
});

const url = process.env.FLEET_SCOPE_TEST_URL;
describe.skipIf(!url)("causes with a database", () => {
  const db = new PrismaClient({ datasourceUrl: url });
  afterAll(() => db.$disconnect());
  it("stores a hotel's causes, and shows them only to staff who may see that hotel", async () => {
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
    const headers = bearer((await tokenFor("ADMINISTRATOR")).token), id = "causes-" + Date.now(), brand = "Brand " + id;
    try {
      const { key } = (await app.inject({ method: "POST", url: "/api/fleet/hotels", headers, payload: { id, name: "Causes", region: "East", brand } })).json();
      const at = Date.now(), body = { version: 1, captured: new Date(at).toISOString(), rooms: [], devices: [], controls: [], causes: causesSample(found(firmware(4)), at) };
      const sent = await app.inject({ method: "POST", url: "/api/fleet/report/" + id, headers: bearer(key), payload: body });
      expect([sent.statusCode, sent.headers["x-fleet-causes"]]).toEqual([204, "1"]);
      const path = "/api/fleet/now?" + new URLSearchParams({ brand });
      expect((await app.inject({ url: path, headers })).json()).toMatchObject({ total: 1, problems: 4, causes: [{ title: "4 Chromecasts on firmware 1.56 are offline", hotels: [{ id, name: "Causes" }] }], hotels: [{ id, state: "bad" }] });
      expect((await app.inject({ url: "/api/fleet/now?brand=Another", headers })).json().total).toBe(0);
      expect((await app.inject({ url: path })).statusCode).toBe(401);
      expect((await app.inject({ url: path, headers: bearer((await tokenFor("CONTENT_EDITOR")).token) })).statusCode).toBe(403);
      const elsewhere = await tokenFor("VIEWER");
      await app.users.update(elsewhere.user.id, { fleetSites: ["another-hotel"] } as never);
      expect((await app.inject({ url: path, headers: bearer(elsewhere.token) })).json().total).toBe(0);
    } finally { await db.fleetHotel.deleteMany({ where: { id } }); await app.close(); }
  });
});
