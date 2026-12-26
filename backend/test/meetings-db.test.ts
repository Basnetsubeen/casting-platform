import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerMeetings } from "../src/meetings.js";
import { registerScreens } from "../src/screens.js";
import { PrismaWifiStore } from "../src/wifi-store.js";
import { codeStatus } from "../src/wifi.js";
import { bearer, buildTestApp } from "./helpers.js";

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL, MIN = 60_000, T = Date.parse("2026-12-25T01:00:00Z");
describe.skipIf(!url)("meetings and events on PostgreSQL", () => {
  let db: PrismaClient, t: Awaited<ReturnType<typeof buildTestApp>>, desk: Record<string, string>, editor: Record<string, string>, viewer: Record<string, string>, planId: string, area: string, other: string, kicks = 0, now = T;
  const tag = "M" + Date.now().toString(36).toUpperCase(), iso = (min: number) => new Date(T + min * MIN).toISOString();
  const req = (method: string, path: string, payload?: object, headers = desk) => t.app.inject({ method: method as "GET", url: "/api/meetings" + path, headers, payload });
  const event = (o: object = {}) => ({ title: tag + " Summit", place: "Ballroom", startsAt: iso(60), endsAt: iso(180), openMinutes: 30, planId, areaIds: [area], devices: 200, onScreens: true, ...o });
  const wipe = async () => { await db.meeting.deleteMany({ where: { title: { startsWith: tag } } }); await db.wifiSession.deleteMany({ where: { planId } }); await db.wifiCode.deleteMany({ where: { planId } }); };
  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    db = new PrismaClient({ datasourceUrl: url });
    t = await buildTestApp((app) => {
      app.decorate("wifi", new PrismaWifiStore(db)); app.decorate("reconciler", { kick: () => { kicks++; } } as never); app.decorate("media", { items: async () => [] } as never);
      registerMeetings(app, db, async () => [{ tests: [{ down: 400 }, { down: null }] }, { tests: [{ down: 100 }] }], () => now);
      registerScreens(app, db);
    });
    desk = bearer((await t.tokenFor("FRONT_DESK")).token); editor = bearer((await t.tokenFor("CONTENT_EDITOR")).token); viewer = bearer((await t.tokenFor("VIEWER")).token);
    planId = (await t.app.wifi.createPlan({ name: tag, downKbps: 10_000, upKbps: 5_000, maxDevices: 3, durationMinutes: 1440 })).id;
    const make = async (name: string) => (await db.wifiArea.create({ data: { name: tag + name, kind: "MEETING", bindings: [], settings: { methods: ["code"] }, secret: "x" } })).id;
    area = await make("a"); other = await make("b");
  });
  beforeEach(async () => { await wipe(); now = T; kicks = 0; });
  afterAll(async () => { await wipe(); await db.wifiPlan.deleteMany({ where: { id: planId } }); await db.wifiArea.deleteMany({ where: { name: { startsWith: tag } } }); await db.lobbyScreen.deleteMany({ where: { name: { startsWith: tag } } }); await db.screenShow.deleteMany({ where: { name: { startsWith: tag } } }); await t.app.close(); await db.$disconnect(); });

  it("opens the event's own Wi-Fi shortly before it starts, and closes it at the end", async () => {
    const made = await req("POST", "", event({ code: "summit 2027" }));
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({ title: tag + " Summit", code: "SUMMIT2027", devices: 200, areaIds: [area], online: 0 });
    const code = (await t.app.wifi.findCode("SUMMIT2027"))!, plan = (await t.app.wifi.getPlan(planId))!;
    expect([29, 31, 179, 181].map((m) => codeStatus(code, plan, new Date(T + m * MIN)))).toEqual(["unused", "active", "active", "expired"]);
    expect((await req("POST", "", event({ code: "SUMMIT2027" }))).statusCode).toBe(409);
    expect(await db.meeting.count({ where: { title: { startsWith: tag } } })).toBe(1);
  });
  it("makes a code when none is given, and refuses what can't work", async () => {
    expect((await req("POST", "", event())).json().code).toMatch(/^[A-Z0-9]{6,}$/);
    for (const bad of [{ endsAt: iso(60) }, { endsAt: iso(60 * 24 * 40) }, { title: " " }, { planId: "gone" }, { areaIds: ["gone"] }, { devices: 0 }]) expect((await req("POST", "", event(bad))).statusCode).toBe(400);
    expect((await req("POST", "", event(), viewer)).statusCode).toBe(403);
    expect((await req("GET", `?from=${iso(0)}&to=${iso(600)}`, undefined, viewer)).statusCode).toBe(403);
  });
  it("moves everyone's time when the event runs late, and cuts them off when it is cancelled", async () => {
    const { id, codeId } = (await req("POST", "", event())).json();
    const s = await t.app.wifi.startSession({ mac: "02:00:00:00:00:01", ip: "10.10.20.5", method: "CODE", planId, codeId, downKbps: 1, upKbps: 1, startedAt: new Date(T + 50 * MIN), expiresAt: new Date(T + 180 * MIN) });
    expect((await req("PUT", "/" + id, event({ endsAt: iso(240), devices: 50, downKbps: 4000, upKbps: null }))).json()).toMatchObject({ devices: 50, downKbps: 4000, wantMbps: 200, endsAt: iso(240), online: 1 });
    const now2 = (await t.app.wifi.getSession(s.id))!;
    expect([now2.expiresAt.toISOString(), now2.downKbps, now2.upKbps]).toEqual([iso(240), 4000, 5000]);
    expect(kicks).toBeGreaterThan(0);
    expect((await req("DELETE", "/" + id)).statusCode).toBe(204);
    expect((await t.app.wifi.getCode(codeId))!.revokedAt).not.toBeNull();
    const closed = (await req("POST", "", event())).json();
    await t.app.wifi.updateCode(closed.codeId, { revokedAt: new Date() });
    expect((await req("GET", `?from=${iso(0)}&to=${iso(600)}`)).json().events[0]).toMatchObject({ closed: true, wantMbps: 0 });
    expect((await req("PUT", "/" + id, event())).statusCode).toBe(404);
  });
  it("warns about two events in one place, and about more than the lines can carry", async () => {
    await req("POST", "", event({ title: tag + " One" }));
    await req("POST", "", event({ title: tag + " Two", startsAt: iso(170), endsAt: iso(300), devices: 20 }));
    await req("POST", "", event({ title: tag + " Three", areaIds: [other], startsAt: iso(400), endsAt: iso(500), devices: 20 }));
    const { events, lineMbps } = (await req("GET", `?from=${iso(0)}&to=${iso(600)}`)).json();
    expect(lineMbps).toBe(500);
    expect(events.map((e: { title: string; clashes: string[]; wantMbps: number }) => [e.title.slice(tag.length + 1), e.clashes.length, e.wantMbps])).toEqual([["One", 1, 2200], ["Two", 1, 2200], ["Three", 0, 200]]);
    expect((await req("GET", `?from=${iso(350)}&to=${iso(600)}&v=2`)).json().events).toHaveLength(1);
  });
  it("counts the busiest moment of a long event, not every event it touches", async () => {
    await req("POST", "", event({ title: tag + " Long", areaIds: [other], devices: 10, endsAt: iso(600) }));
    await req("POST", "", event({ title: tag + " Early", endsAt: iso(120), devices: 20 }));
    await req("POST", "", event({ title: tag + " Late", startsAt: iso(120), endsAt: iso(200), devices: 30 }));
    const { events } = (await req("GET", `?from=${iso(0)}&to=${iso(600)}`)).json();
    expect(events.map((e: { title: string; wantMbps: number }) => [e.title.slice(tag.length + 1), e.wantMbps]).sort()).toEqual([["Early", 300], ["Late", 400], ["Long", 400]]);
  });
  it("says how the event's Wi-Fi was used", async () => {
    const { id, codeId } = (await req("POST", "", event())).json();
    const at = (n: number, from: number, to: number, bytes: number) => db.wifiSession.create({ data: { mac: "02:00:00:00:00:0" + n, ip: "10.10.20." + n, method: "CODE", planId, codeId, downKbps: 1, upKbps: 1, startedAt: new Date(T + from * MIN), expiresAt: new Date(T + 180 * MIN), endedAt: new Date(T + to * MIN), bytesDown: BigInt(bytes), bytesUp: 0n } });
    await at(1, 60, 120, 1e9); await at(2, 90, 180, 5e8); await at(1, 130, 170, 0); await at(3, 175, 180, 0);
    now = T + 200 * MIN;
    const r = (await req("GET", `/${id}/report`)).json();
    expect(r).toMatchObject({ devices: 3, signIns: 4, peak: 2, bytes: 1.5e9 });
    expect(r.online.find((v: [number, number]) => v[0] === T + 105 * MIN)[1]).toBe(2);
  });
  it("lists today's public events on a lobby screen that asks for them", async () => {
    const hour = 60, soon = Date.now(), on = (o: object) => event({ startsAt: new Date(soon - 5 * MIN).toISOString(), endsAt: new Date(soon + hour * MIN).toISOString(), ...o });
    now = soon;
    await req("POST", "", on({})); await req("POST", "", on({ title: tag + " Private", onScreens: false }));
    await req("POST", "", on({ title: tag + " Over", startsAt: new Date(soon - 90 * MIN).toISOString(), endsAt: new Date(soon - 30 * MIN).toISOString() }));
    const call = (method: string, path: string, payload?: object, headers = editor) => t.app.inject({ method: method as "GET", url: path, headers, payload });
    const show = async (events: boolean) => (await call("POST", "/api/screen-shows", { name: tag + events, ticker: null, clock: true, items: [], events })).json().id;
    const { id } = (await call("POST", "/api/screens", { name: tag, showId: await show(true), schedule: [] })).json();
    const { code } = (await call("POST", `/api/screens/${id}/code`, {})).json(), h = { "x-screen": (await call("POST", "/api/screen/pair", { code }, {})).json().token };
    const seen = (await call("GET", "/api/screen", undefined, h)).json();
    expect(seen.events).toMatchObject([{ title: tag + " Summit", place: "Ballroom" }]);
    expect(JSON.stringify(seen)).not.toMatch(/code|devices/i);
    await call("PUT", "/api/screens/" + id, { name: tag, showId: await show(false), schedule: [] });
    expect((await call("GET", "/api/screen", undefined, h)).json().events).toBeUndefined();
  });
});
