import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerAutomation, simulate, type Rule } from "../src/automation.js";
import { lineEvents, registerEvents, type HotelEvent } from "../src/events.js";
import { ruleSchema } from "../src/automation.js";
import { tvsOff } from "../src/tvs-off.js";
import { bearer, buildTestApp } from "./helpers.js";

const MIN = 60_000, T = Date.parse("2031-03-03T10:00:00Z");
const rule = (more: Partial<Rule> = {}): Rule => ({ name: "Cut off infected", on: true, trial: false, when: { kind: "threat", count: 1, minutes: 10 }, actions: [{ do: "isolate", minutes: 60 }], cooldown: 30, perHour: 5, ...more });
const threat = (at: number, mac = "02:00:00:00:00:01", more: Partial<HotelEvent> = {}): HotelEvent => ({ id: `t:${mac}:${at}`, at, kind: "threat", product: "security", level: "high", title: "Botnet contact", device: { mac }, network: "port3", outgoing: true, ...more });

describe("automation rules", () => {
  it("runs once for each device until the wait is over", () => {
    const e = [threat(T), threat(T + 5 * MIN), threat(T + 6 * MIN, "02:00:00:00:00:02"), threat(T + 31 * MIN)];
    expect(simulate(rule(), e).map((r) => [r.at - T, r.target])).toEqual([[0, "02:00:00:00:00:01"], [6 * MIN, "02:00:00:00:00:02"], [31 * MIN, "02:00:00:00:00:01"]]);
  });
  it("waits for enough of them in the time, counted for each device", () => {
    const r = rule({ when: { kind: "threat", count: 3, minutes: 10 } });
    expect(simulate(r, [threat(T), threat(T + MIN), threat(T + 2 * MIN, "02:00:00:00:00:02"), threat(T + 20 * MIN)])).toEqual([]);
    expect(simulate(r, [threat(T), threat(T + MIN), threat(T + 2 * MIN)]).map((x) => x.at - T)).toEqual([2 * MIN]);
  });
  it("stops at its hourly limit, whatever happens", () => {
    const e = Array.from({ length: 30 }, (_, i) => threat(T + i * 1000, "02:00:00:00:01:" + String(i).padStart(2, "0")));
    expect(simulate(rule({ perHour: 5 }), e)).toHaveLength(5);
  });
  it("only looks at what was asked for", () => {
    const when = { kind: "threat" as const, count: 1, minutes: 10, level: "high" as const, network: "port3", text: "botnet" };
    expect(simulate(rule({ when }), [threat(T)])).toHaveLength(1);
    for (const more of [{ level: "medium" as const }, { network: "port2" }, { title: "Scan" }, { kind: "line.down" as const }]) expect(simulate(rule({ when }), [threat(T, undefined, more)])).toEqual([]);
  });
  it("can keep to hours that run past midnight", () => {
    const at = (h: number) => new Date(2031, 2, 3, h, 30).getTime(), when = { kind: "threat" as const, count: 1, minutes: 10, from: 22 * 60, to: 6 * 60 };
    expect([5, 12, 23].map((h) => simulate(rule({ when }), [threat(at(h))]).length)).toEqual([1, 0, 1]);
  });
});

describe("switching TVs off after check-out", () => {
  const left = (more: Partial<Rule> = {}) => ruleSchema.safeParse(rule({ name: "Off", when: { kind: "guest.left", count: 1, minutes: 10 }, actions: [{ do: "off" }], ...more }));
  it("is only for a room somebody left", () => {
    expect(left().success).toBe(true);
    for (const kind of ["guest.arrived", "device.offline", "threat"] as const) expect(left({ when: { kind, count: 1, minutes: 10 } }).success).toBe(false);
  });
  it("lets a morning of check-outs through, and keeps the low limit for everything else", () => {
    expect(left({ perHour: 500 }).success).toBe(true);
    expect(left({ perHour: 501 }).success).toBe(false);
    expect(ruleSchema.safeParse(rule({ perHour: 61 })).success).toBe(false);
  });
  const tv = (id: string, roomNumber: string, platform = "android-tv") => ({ id, name: id, roomNumber, platform });
  it("switches off only that room's Android TVs, and says which it could not", async () => {
    const asked: string[] = [], send = async (id: string) => { asked.push(id); return id === "b" ? "ADB is unauthorized on this TV" : null; };
    expect(await tvsOff("7", [tv("a", "7"), tv("x", "8"), tv("cc", "7", "chromecast")], send)).toBe("The TV was switched off.");
    expect(asked).toEqual(["a"]);
    await expect(tvsOff("7", [tv("a", "7"), tv("b", "7")], send)).rejects.toThrow("1 of 2 TVs was switched off. b: ADB is unauthorized on this TV");
    await expect(tvsOff("7", [tv("lg", "7", "webos")], send)).rejects.toThrow("No TV in this room can be switched off from here. Only Android TVs and Samsung hotel TVs that are on can.");
    expect(await tvsOff("7", [tv("s", "7", "samsung-tizen")], send, 1)).toBe("A Samsung TV was asked to go to standby, within half a minute.");
    expect(await tvsOff("7", [tv("a", "7")], send, 2)).toBe("The TV was switched off. 2 Samsung TVs were asked to go to standby, within half a minute.");
  });
});

describe("internet line events", () => {
  const day = (...loss: (number | null)[]) => [{ id: "port1", day: loss.map((l, i) => [T + i * 5 * MIN, 10, l, 0, 0]) }];
  it("tells when a line stops and comes back, never for a five minutes that isn't over", () => {
    const end = T + 60 * MIN;
    expect(lineEvents(day(0, 100, 100, 0), end).map((e) => [e.kind, (e.at - T) / MIN])).toEqual([["line.down", 10], ["line.up", 20]]);
    expect(lineEvents(day(0, 100), T + 7 * MIN)).toEqual([]);
  });
  it("does not call an unchecked line down or up", () => {
    expect(lineEvents(day(100, null, 100, 0), T + 60 * MIN).map((e) => e.kind)).toEqual(["line.down", "line.up"]);
    expect(lineEvents(day(null, 0), T + 60 * MIN)).toEqual([]);
  });
});

const url = process.env.FLEET_SCOPE_TEST_URL;
describe.skipIf(!url)("automation on PostgreSQL", () => {
  const db = new PrismaClient({ datasourceUrl: url });
  let now = T, threats: object[] = [], dm: object[] = [], gear: object[] = [], air: object[] = [], sent: unknown[][] = [], down = false, heard: object[] = [], mails: string[] = [];
  let app: any, admin: any, tech: any, desk: any, auto: ReturnType<typeof registerAutomation>, events: ReturnType<typeof registerEvents>;
  const call = (method: string, path: string, payload?: object, headers = admin) => app.inject({ method, url: "/api/ops/" + path, headers, payload });
  const row = (at: number, more = {}) => ({ sid: 1, at, last: at, count: 1, title: "Botnet contact", category: "Malware", severity: "critical", blocked: true, outgoing: true, network: "port3", device: { ip: "10.10.20.7", mac: "02:00:00:00:00:01" }, remote: "198.51.100.9", port: 443, host: "bad.example", ...more });
  const wipe = async () => {
    await db.automation.deleteMany(); await db.deviceSighting.deleteMany(); await db.knownDevice.deleteMany({ where: { mac: { startsWith: "02:00:00:00" } } });
    await db.siteConfig.deleteMany({ where: { id: { in: ["screen-alert", "sightings"] } } }); await db.room.deleteMany({ where: { roomNumber: { startsWith: "AUTO-" } } }); await db.alert.deleteMany({ where: { key: "auto-test" } }); await db.auditEvent.deleteMany({ where: { username: "auto-test" } });
  };
  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    const plan = { ports: [{ portId: "port1", role: "WAN" }, { portId: "port2", role: "HOTSPOT", subnet: "10.10.10.0/24" }, { portId: "port3", role: "CORPORATE", subnet: "10.10.20.0/24" }], rules: [] };
    const built = await buildTestApp((a) => {
      events = registerEvents(a, db, {
        security: async (path) => { if (down) throw new Error("down"); return path === "/events" ? { threats } : { networks: [{ id: "port2", mayOpen: false }, { id: "port3", mayOpen: true }] }; },
        deviceEvents: async () => dm as never, devices: async () => [{ id: "cc1", name: "Chromecast 1", platform: "chromecast", roomNumber: "AUTO-1" }] as never, lines: async () => ({ lines: [] }), equipment: async () => gear as never, air: async () => air as never,
        gateway: async (path) => (path === "/tables" ? { neighbours: heard } : { config: plan }),
      }, () => now);
      auto = registerAutomation(a, db, events, {
        isolate: async (mac, minutes) => { sent.push(["isolate", mac, minutes]); }, restart: async (id) => { sent.push(["restart", id]); return "Restarting."; }, power: async (id) => { sent.push(["power", id]); return "On again."; }, off: async (room) => { sent.push(["off", room]); return "The TV was switched off."; },
        email: async (subject) => { mails.push(subject); return true; },
      }, () => now);
    });
    app = built.app; admin = bearer((await built.tokenFor("ADMINISTRATOR")).token); tech = bearer((await built.tokenFor("IT_TECHNICIAN")).token); desk = bearer((await built.tokenFor("FRONT_DESK")).token);
  });
  beforeEach(async () => { await wipe(); now = T; threats = []; dm = []; gear = []; sent = []; mails = []; heard = []; air = []; down = false; });
  afterAll(async () => { await wipe(); await app?.close(); await db.$disconnect(); });
  const add = async (r: Partial<Rule> = {}, headers = admin) => { const a = await call("POST", "automations", rule(r), headers); if (a.statusCode === 201) await db.automation.update({ where: { id: a.json().id }, data: { since: new Date(T - MIN) } }); return a; };

  it("acts once, writes down what it did, and never twice for the same event", async () => {
    expect((await add()).statusCode).toBe(201);
    threats = [row(T)]; now = T + 1000;
    await auto.run(); await auto.run();
    expect(sent).toEqual([["isolate", "02:00:00:00:00:01", 60]]);
    const { items } = (await call("GET", "automations")).json();
    expect(items[0]).toMatchObject({ day: 1, last: { state: "DONE", title: "Botnet contact", results: [{ do: "isolate", ok: true }] } });
  });
  it("only writes down what it would do while on trial", async () => {
    await add({ trial: true }); threats = [row(T)]; now = T + 1000;
    await auto.run();
    expect(sent).toEqual([]);
    expect((await call("GET", "automations")).json().items[0].last).toMatchObject({ state: "TRIAL" });
  });
  it("tells of a switch that stopped answering, and one that came back", async () => {
    gear = [{ id: "a", at: T - MIN, kind: "up", equipment: "e1", name: "Core", type: "switch", minutes: 12 }, { id: "b", at: T - 2 * MIN, kind: "down", equipment: "e1", name: "Core", type: "switch" }, { id: "c", at: T - 3 * MIN, kind: "restarted", equipment: "e2", name: "AP 1", type: "ap" }];
    expect((await events.read({ from: T - 10 * MIN, to: T, kinds: ["equipment.down", "equipment.up", "equipment.restarted"] })).events).toMatchObject([
      { kind: "equipment.restarted", title: "AP 1 restarted", level: "medium", device: { id: "e2" } }, { kind: "equipment.down", title: "Core stopped answering", level: "high" }, { kind: "equipment.up", title: "Core is back", detail: "It was away for 12 minutes." }]);
  });
  it("tells of an access point that copies the hotel’s Wi-Fi name, once", async () => {
    air = [{ id: "de:ad", at: T - MIN, kind: "copy", name: "Hotel Guest", near: ["Floor 1"] }, { id: "be:ef", at: T - 2 * MIN, kind: "plugged", name: "linksys", near: [] }];
    expect((await events.read({ from: T - 10 * MIN, to: T, kinds: ["wifi.stranger"] })).events).toMatchObject([
      { kind: "wifi.stranger", title: "An unknown access point is on a hotel cable", level: "critical", product: "security" }, { kind: "wifi.stranger", title: "Someone copies the hotel’s Wi-Fi name", detail: "“Hotel Guest”. Heard best at Floor 1." }]);
    await add({ name: "Copied Wi-Fi", when: { kind: "wifi.stranger", count: 1, minutes: 10 }, actions: [{ do: "email" }] });
    now = T + 1000; await auto.run(); await auto.run();
    expect(mails).toHaveLength(1);
  });
  it("ignores what happened before it was switched on, or too long ago to matter", async () => {
    const id = (await add()).json().id;
    threats = [row(T - 5 * MIN)]; await auto.run();
    await db.automation.update({ where: { id }, data: { since: new Date(T - 60 * MIN) } });
    threats = [row(T - 30 * MIN)]; await auto.run();
    expect(sent).toEqual([]);
  });
  it("never cuts off a device that was the target of an attack", async () => {
    await add(); threats = [row(T, { outgoing: false })]; now = T + 1000;
    await auto.run();
    expect(sent).toEqual([]);
    expect((await call("GET", "automations")).json().items[0].last).toMatchObject({ state: "FAILED", results: [{ ok: false }] });
  });
  it("lets staff build only what their own role may do", async () => {
    expect((await call("GET", "automations", undefined, desk)).statusCode).toBe(403);
    expect((await add({}, tech)).statusCode).toBe(201);
    const message = { name: "Welcome", when: { kind: "guest.arrived" as const, count: 1, minutes: 10 }, actions: [{ do: "message" as const, title: "Welcome", body: "Hello {guest}", rooms: "event" as const }] };
    expect((await add(message, tech)).statusCode).toBe(403);
    expect((await add(message)).statusCode).toBe(201);
    expect((await add({ actions: [{ do: "task", title: "Check it" }] })).json().message).toMatch(/room/);
  });
  it("turns one product's event into an action in another", async () => {
    const room = await db.room.create({ data: { roomNumber: "AUTO-1", chromecastIp: "10.10.30.1", pairingCode: "AUT1", pairingCodeUntil: new Date(T), guestDisplayName: "Test" } });
    await add({ name: "Dead Chromecast", when: { kind: "device.offline", count: 1, minutes: 10 }, actions: [{ do: "restart" }, { do: "task", title: "Look at the Chromecast" }, { do: "screen", text: "TV help is on the way", minutes: 30 }, { do: "email" }] });
    dm = [{ id: "e1", at: new Date(T).toISOString(), deviceId: "cc1", level: "error", type: "status", message: "Went offline." }]; now = T + 1000;
    await auto.run();
    expect(sent).toEqual([["restart", "cc1"]]);
    expect(await db.roomRequest.findMany({ where: { roomId: room.id } })).toMatchObject([{ title: "Look at the Chromecast", source: "automation" }]);
    expect((await db.siteConfig.findUnique({ where: { id: "screen-alert" } }))!.payload).toMatchObject({ text: "TV help is on the way" });
    expect(mails).toHaveLength(1);
  });
  it("switches the TV off after check-out, unless somebody else has moved in", async () => {
    const room = await db.room.create({ data: { roomNumber: "AUTO-1", chromecastIp: "10.10.30.1", pairingCode: "AUT1", pairingCodeUntil: new Date(T) } });
    const left = (n: number) => db.pmsEvent.create({ data: { type: "checkOut", room: "AUTO-1", result: "APPLIED", at: new Date(T + n * MIN) } });
    await db.pmsEvent.deleteMany({ where: { room: "AUTO-1" } });
    await add({ name: "Off", when: { kind: "guest.left", count: 1, minutes: 10 }, actions: [{ do: "off" }], cooldown: 5 });
    await left(0); now = T + 1000; await auto.run();
    expect(sent).toEqual([["off", "AUTO-1"]]);
    await db.room.update({ where: { id: room.id }, data: { guestDisplayName: "Next guest" } });
    await left(6); now = T + 6 * MIN + 1000; await auto.run();
    expect(sent).toHaveLength(1);
    expect((await call("GET", "automations")).json().items[0].last).toMatchObject({ state: "FAILED", results: [{ text: "Left on, because a guest is checked in." }] });
    await db.pmsEvent.deleteMany({ where: { room: "AUTO-1" } });
  });
  it("restarts an access point that stopped answering through its socket, once in six hours", async () => {
    await add({ name: "AP", when: { kind: "equipment.down", count: 1, minutes: 10 }, actions: [{ do: "restart" }], cooldown: 5 });
    const down = (n: number) => ({ id: "ap-" + n, at: T + n * MIN, kind: "down", equipment: "e2", name: "AP 1", type: "ap" });
    gear = [down(0)]; now = T + 1000; await auto.run();
    gear = [down(7), down(0)]; now = T + 7 * MIN + 1000; await auto.run();
    expect(sent).toEqual([["power", "e2"]]);
  });
  it("tries on the last week without doing anything", async () => {
    threats = [row(T - 2 * 86_400_000)];
    const r = (await call("POST", "automations/preview", rule())).json();
    expect(r).toMatchObject({ days: 7, runs: [{ title: "Botnet contact" }] });
    expect(sent).toEqual([]); expect(await db.automationRun.count()).toBe(0);
  });

  it("reports a stranger on a hotel network once, and nobody on the first look or on guest Wi-Fi", async () => {
    heard = [{ mac: "02:00:00:00:00:0a", port: "port3", address: "10.10.20.10" }];
    await events.look(); // The first look only learns what is already there.
    heard.push({ mac: "02:00:00:00:00:0b", port: "port3", address: "10.10.20.11" }, { mac: "02:00:00:00:00:0c", port: "port2", address: "10.10.10.9" });
    now = T + MIN; await events.look(); now = T + 2 * MIN; await events.look();
    const list = (await events.read({ from: T - MIN, to: now, kinds: ["device.unknown"] })).events;
    expect(list.map((e) => [e.device!.mac, e.at])).toEqual([["02:00:00:00:00:0b", T + MIN]]);
  });
  it("puts everything on one timeline, and says what could not be read", async () => {
    await db.alert.create({ data: { key: "auto-test", kind: "iptv", severity: "critical", title: "Channel 5 has no healthy feed", detail: "", page: "iptv", openedAt: new Date(T), clearedAt: new Date(T + 3 * MIN) } });
    await db.auditEvent.create({ data: { at: new Date(T + MIN), username: "auto-test", method: "PUT", route: "/api/security/policy", target: null, status: 200 } });
    threats = [row(T + 2 * MIN), row(T + 2 * MIN, { network: "port2", sid: 2, host: "private.example", device: { ip: "10.10.10.5", mac: "02:00:00:00:00:05" } })]; now = T + 5 * MIN;
    const get = async (headers = admin) => (await call("GET", `timeline?from=${T - MIN}&to=${now}`, undefined, headers)).json();
    const all = await get();
    expect(all.events.map((e: HotelEvent) => e.kind)).toEqual(["alert.cleared", "threat", "threat", "change", "alert"]);
    // A guest's device is never named.
    expect(JSON.stringify(all)).not.toMatch(/10\.10\.10\.5|private\.example|00:00:05/);
    expect((await get(desk)).events.map((e: HotelEvent) => e.kind)).toEqual(["alert.cleared", "alert"]);
    down = true;
    expect(await get()).toMatchObject({ missing: ["Security"] });
  });
});
