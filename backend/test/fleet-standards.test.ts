import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerFleet } from "../src/fleet/routes.js";
import { combine, EMPTY, fingerprint } from "../src/fleet/standards.js";
import { StandardsClient } from "../src/fleet/standards-client.js";
import { busyPercent } from "../src/fair-use.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import { bearer, buildTestApp } from "./helpers.js";

const evening = { days: [5], from: "19:00", to: "23:00", percent: 60 };
const all0 = { ...EMPTY, threats: "watch" as const };
const set = (over: object) => ({ ...EMPTY, ...over });

describe("inheritance", () => {
  it("adds up every level, and a lower level can't weaken a higher one", () => {
    const all = set({ threats: "watch", guests: { apps: ["bittorrent"], sites: ["bad.com"], files: [] }, countries: ["XB"], safeSearch: { search: true, youtube: "off" } });
    const brand = set({ threats: "off", busy: [evening], guests: { apps: ["mega", "bittorrent"], sites: [], files: ["programs"], categories: ["adult"] }, countries: ["XA", "XB"], safeSearch: { search: false, youtube: "moderate" } });
    expect(combine([all, brand])).toEqual({ busy: [evening], threats: "watch", guests: { apps: ["bittorrent", "mega"], sites: ["bad.com"], files: ["programs"], categories: ["adult"] }, hotel: { apps: [], sites: [], files: [], categories: [] }, countries: ["XA", "XB"], safeSearch: { search: true, youtube: "moderate" } });
  });
  it("reads a standard saved before countries existed", () => {
    const { countries: _, safeSearch: __, ...older } = all0;
    expect(combine([older as typeof EMPTY])).toEqual(all0);
  });
  it("gives the same fingerprint however the rules were built up, and none for nothing", () => {
    const a = set({ guests: { apps: ["a", "b"], sites: [], files: [] } }), b = set({ guests: { apps: ["b", "a"], sites: [], files: [] } });
    expect(fingerprint(combine([a]))).toBe(fingerprint(combine([b])));
    expect(fingerprint(combine([a]))).toMatch(/^[a-f0-9]{16}$/);
    expect(fingerprint(EMPTY)).toBe("none");
  });
});

describe("at the hotel", () => {
  const settings = set({ busy: [evening], threats: "watch" });
  const client = (over: Partial<ConstructorParameters<typeof StandardsClient>[0]> = {}) => {
    const wifi = new MemoryWifiStore(), sent: unknown[] = [];
    let kept: unknown = null, fetched = 0;
    const make = () => new StandardsClient({ wifi, load: async () => kept, save: async (v) => { kept = v; }, fetch: async () => { fetched++; return { hash: "abc", settings }; }, security: async (s) => { sent.push(s); return true; }, ...over });
    return { wifi, sent, make, client: make(), fetched: () => fetched };
  };
  it("fetches once, applies on top of the hotel's own settings, and says so", async () => {
    const h = client();
    await h.wifi.saveFairUse({ busy: [{ days: [1], from: "08:00", to: "09:00", percent: 80, planIds: [] }] });
    await h.client.start();
    expect(h.client.answer).toBe("none");
    await h.client.offered("abc"); await h.client.offered("abc");
    expect(h.fetched()).toBe(1);
    expect(h.client.answer).toBe("abc");
    const fair = await h.wifi.fairUse();
    expect(fair).toMatchObject({ busy: [{ percent: 80 }], standard: [{ ...evening, planIds: [] }] });
    expect(busyPercent([...fair.busy, ...fair.standard], "any", new Date("2026-12-25T20:00:00"))).toBe(60);
    expect(h.sent).toEqual([{ threats: "watch", guests: EMPTY.guests, hotel: EMPTY.hotel, countries: [], safeSearch: EMPTY.safeSearch }]);
    // After a restart it is applied again without asking the hub.
    const again = h.make(); await again.start();
    expect([again.answer, h.fetched(), h.sent.length]).toEqual(["abc", 1, 2]);
  });
  it("keeps trying while the security service is down, and tells the hub", async () => {
    let up = false;
    const h = client({ security: async () => up });
    await h.client.start(); await h.client.offered("abc");
    expect(h.client.answer).toBe("abc!security");
    up = true; await h.client.offered("abc");
    expect(h.client.answer).toBe("abc");
  });
  it("keeps what it has when the hub is old, unreachable or sends nonsense", async () => {
    let reply: () => Promise<unknown> = async () => ({ hash: "abc", settings });
    const h = client({ fetch: () => reply() });
    await h.client.start(); await h.client.offered("abc");
    await h.client.offered(null);
    reply = async () => { throw Error("offline"); };
    await h.client.offered("def");
    reply = async () => ({ hash: "def", settings: { ...settings, busy: [{ ...evening, percent: 0 }] } });
    await h.client.offered("def");
    expect(h.client.answer).toBe("abc");
    expect((await h.wifi.fairUse()).standard).toHaveLength(1);
  });
});

const url = process.env.FLEET_SCOPE_TEST_URL, db = url ? new PrismaClient({ datasourceUrl: url }) : null!, tag = randomUUID().slice(0, 8);
describe.skipIf(!url)("on the hub", () => {
  let ctx: Awaited<ReturnType<typeof buildTestApp>>, admin: { authorization: string };
  const call = (method: "GET" | "POST" | "PUT", path: string, payload?: object, headers: Record<string, string> = admin) => ctx.app.inject({ method, url: "/api/fleet/" + path, headers, ...(payload ? { payload } : {}) });
  const unit = async (name: string, kind: string, parentId: string | null) => (await call("POST", "hotels/portfolio/units", { name: name + tag, kind, parentId })).json().id as string;
  const hotel = async (name: string, unitId: string) => ({ id: tag + name, key: (await call("POST", "hotels", { id: tag + name, name, unitId })).json().key as string });
  const report = (h: { id: string; key: string }, standard?: string) => call("POST", "report/" + h.id, { version: 1, captured: new Date().toISOString(), controls: [], rooms: [], devices: [] }, { ...bearer(h.key), ...(standard === undefined ? {} : { "x-standards": standard }) });
  beforeAll(async () => { ctx = await buildTestApp((a) => registerFleet(a, db)); admin = bearer((await ctx.tokenFor("ADMINISTRATOR")).token); });
  afterAll(async () => {
    await db.fleetHotel.deleteMany({ where: { id: { startsWith: tag } } });
    const mine = await db.fleetUnit.findMany({ where: { name: { endsWith: tag } } });
    await db.fleetStandard.deleteMany({ where: { unitId: { in: ["all", ...mine.map((u) => u.id)] } } });
    for (let n = 1; n;) n = await db.$executeRaw`DELETE FROM "FleetUnit" u WHERE name LIKE ${"%" + tag} AND NOT EXISTS (SELECT 1 FROM "FleetUnit" c WHERE c."parentId"=u.id)`;
    await ctx.app.close(); await db.$disconnect();
  });

  it("offers each hotel what it inherits, follows moves, and shows who applies it", async () => {
    const region = await unit("Region", "REGION", null), brand = await unit("Brand", "BRAND", region), other = await unit("Other", "REGION", null);
    const a = await hotel("a", brand), b = await hotel("b", other);
    expect((await report(a, "none")).headers["x-standards"]).toBe("none");
    const put = (id: string, settings: object, seen: string | null = null) => call("PUT", "standards/" + id, { settings, seen });
    expect((await put(region, set({ threats: "watch" }))).statusCode).toBe(200);
    expect((await put(brand, set({ busy: [evening] }))).statusCode).toBe(200);
    const offered = (await report(a, "none")).headers["x-standards"] as string;
    expect(offered).toMatch(/^[a-f0-9]{16}$/);
    expect((await report(b, "none")).headers["x-standards"]).toBe("none");
    const got = await call("POST", "report/" + a.id + "/standards", {}, bearer(a.key));
    expect(got.json()).toEqual({ hash: offered, settings: set({ threats: "watch", busy: [evening] }) });
    expect((await call("POST", "report/" + a.id + "/standards", {}, bearer(b.key))).statusCode).toBeGreaterThanOrEqual(401);

    const state = async () => { const r = (await call("GET", "standards")).json(); return { ...r, hotels: r.hotels.filter((x: { id: string }) => x.id.startsWith(tag)) }; };
    expect((await state()).hotels).toMatchObject([{ id: a.id, state: "waiting" }]);
    await report(a, offered + "!security");
    expect((await state()).hotels).toMatchObject([{ id: a.id, state: "problem", problem: "security" }]);
    await report(a, offered);
    const done = await state();
    expect(done.hotels).toEqual([]);
    expect(done.counts[brand]).toMatchObject({ following: 1 });
    // An older hotel never answers, and says why it isn't following.
    await report(a);
    expect((await state()).hotels).toMatchObject([{ id: a.id, state: "unsupported" }]);

    expect((await call("POST", "hotels/portfolio/move", { hotels: [a.id], unitId: other })).statusCode).toBe(200);
    expect((await report(a, offered)).headers["x-standards"]).toBe("none");
  });
  it("refuses a change based on an old copy, a wrong place and anyone but an administrator", async () => {
    const region = await unit("Shared", "REGION", null), put = (id: string, body: object, headers = admin) => call("PUT", "standards/" + id, body, headers);
    const first = await put(region, { settings: set({ threats: "watch" }), seen: null });
    expect((await put(region, { settings: EMPTY, seen: null })).statusCode).toBe(409);
    expect((await put(region, { settings: EMPTY, seen: first.json().updatedAt })).statusCode).toBe(200);
    expect(await db.fleetStandard.findUnique({ where: { unitId: region } })).toBeNull();
    expect((await put("nowhere", { settings: EMPTY, seen: null })).statusCode).toBe(404);
    expect((await put(region, { settings: { ...EMPTY, guests: { ...EMPTY.guests, sites: ["not a site"] } }, seen: null })).statusCode).toBe(400);
    const viewer = bearer((await ctx.tokenFor("VIEWER")).token);
    expect((await put(region, { settings: EMPTY, seen: null }, viewer)).statusCode).toBe(403);
    expect((await call("GET", "standards", undefined, viewer)).statusCode).toBe(403);
  });
  it("goes with the part it belongs to", async () => {
    const region = await unit("Short", "REGION", null);
    await call("PUT", "standards/" + region, { settings: set({ threats: "block" }), seen: null });
    expect((await call("POST", `hotels/portfolio/units/${region}/delete`, {})).statusCode).toBe(200);
    expect(await db.fleetStandard.findUnique({ where: { unitId: region } })).toBeNull();
  });
});
