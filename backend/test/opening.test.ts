import { describe, expect, it } from "vitest";
import type { Reading } from "../src/alerts/checks.js";
import { opening, type OpeningFacts } from "../src/opening.js";

const now = Date.parse("2026-12-31T10:00:00Z"), DAY = 86_400_000;
const up = (id: string, name = id, state: Reading["state"] = "up", detail = "Responding", more: Partial<Reading> = {}): Reading => ({ id, name, state, detail, ...more });
const box = (id: string, more: object = {}) => ({ id, name: "Chromecast " + id, kind: "cast" as const, status: "online", seen: now, playing: false, test: { at: now - DAY, ok: true }, ...more });
const room = (n: string, devices: object[] = [box(n)], more: object = {}) => ({ room: n, occupied: false, left: null, casting: 0, codes: 0, tablet: null, requests: [], orders: 0, wrong: [], devices, ...more }) as NonNullable<OpeningFacts["rooms"]>[number];
const good: OpeningFacts = {
  now, services: [up("network-config-service", "Gateway"), up("portal-service", "Guest Wi-Fi"), up("guest-check", "Guest networks"), up("pms-service", "Property system"), up("security-service", "Traffic security")],
  pending: false, lines: [{ name: "Fibre", measured: true }, { name: "Cable", measured: true }], plans: 2, rooms: [room("101", [box("101")], { tablet: now }), room("102")],
  channels: { on: 40, off: [], unchecked: 0 }, email: true, backup: { lastSuccessAt: new Date(now - DAY / 2).toISOString(), failing: false, verified: true }, weakKey: false, firstPassword: false, admins: 2, drill: new Date(now - DAY),
};
const at = (f: Partial<OpeningFacts>, id: string) => opening({ ...good, ...f }).checks.find((c) => c.id === id)!;
const service = (id: string, r: Reading) => ({ services: good.services!.map((s) => (s.id === id ? r : s)) });

describe("ready to open", () => {
  it("says yes only when every check that matters was made and passed", () => {
    const r = opening(good);
    expect(r).toMatchObject({ ready: true, say: "Ready to open", todo: 0, unknown: 0 });
    expect(r.checks.every((c) => c.state === "good" && c.href.startsWith("/") && c.now)).toBe(true);
  });
  it("never counts what it can't read as fine", () => {
    const r = opening({ now, services: null, pending: null, lines: null, plans: null, rooms: null, channels: null, email: null, backup: null, weakKey: false, firstPassword: null, admins: null, drill: undefined });
    expect(r.ready).toBeNull();
    expect(r.checks.filter((c) => c.state === "good").map((c) => c.id)).toEqual(["key"]);
    expect(r.checks.find((c) => c.id === "rooms")!.fix).toContain("service behind it");
    expect(r.say).toMatch(/^\d+ things could not be checked$/);
    expect(opening({ ...good, services: null }).ready).toBeNull();
  });
  it("leaves out what this hotel doesn't have", () => {
    const r = opening({ ...good, channels: { on: 0, off: [], unchecked: 0 }, rooms: [room("101", [{ ...box("a"), kind: "tv", test: null }])], services: good.services!.map((s) => (s.id === "pms-service" ? up(s.id, s.name, "unknown", "Adapter disabled") : s.id === "guest-check" ? up(s.id, s.name, "unknown", "No guest network is set up") : s)) });
    for (const id of ["channels", "casting", "pms", "guest-test", "ipads"]) expect(r.checks.find((c) => c.id === id)!.state).toBe("unused");
    expect(r.ready).toBe(true);
  });
  it("tells what stops the opening from what is only better", () => {
    const r = opening({ ...good, email: false, drill: null, lines: [{ name: "Fibre", measured: false }] });
    expect(r).toMatchObject({ ready: false, say: "1 thing to finish", todo: 1 });
    expect(r.checks.filter((c) => c.state === "part").map((c) => c.id)).toEqual(["speed", "spare-line", "drill"]);
    expect(opening({ ...good, drill: null }).ready).toBe(true);
  });
  it("names the rooms where casting failed, and won't guess about the ones nobody tested", () => {
    expect(at({ rooms: [room("101"), room("102", [box("x", { test: { at: now, ok: false } })])] }, "casting")).toMatchObject({ state: "bad", now: "Failed in room 102" });
    expect(at({ rooms: [room("101"), room("102", [box("x", { test: null })]), room("103", [box("y", { test: { at: now - 31 * DAY, ok: true } })])] }, "casting")).toMatchObject({ state: "unknown", now: "Not tested in the last 30 days: rooms 102 and 103" });
    const many = Array.from({ length: 9 }, (_, i) => room(String(201 + i), [box("z" + i, { test: { at: now, ok: false } })]));
    expect(at({ rooms: many }, "casting").now).toBe("Failed in rooms 201, 202, 203, 204, 205 and 4 more");
    expect(at({ rooms: [room("101", [], {}), room("102")] }, "rooms")).toMatchObject({ state: "part", now: "2 rooms. No TV or Chromecast in room 101" });
    expect(at({ rooms: [] }, "rooms").state).toBe("bad");
    expect(at({ rooms: [room("101", [box("a")], { wrong: ["Chromecast a"] })] }, "places")).toMatchObject({ state: "bad" });
    expect(at({ rooms: [room("101", [box("a")], { tablet: now - 3_600_000 })] }, "ipads")).toMatchObject({ state: "bad", now: "Offline in room 101" });
  });
  it("reads the services as they are", () => {
    expect(at(service("portal-service", up("portal-service", "Guest Wi-Fi", "down", "x")), "services")).toMatchObject({ state: "bad", now: "Stopped: Guest Wi-Fi" });
    expect(at(service("portal-service", up("portal-service", "Guest Wi-Fi", "warning", "x")), "services").state).toBe("part");
    expect(at(service("guest-check", up("guest-check", "Guest networks", "down", "1 of 2 guest networks failed a test")), "guest-test").state).toBe("bad");
    expect(at(service("guest-check", up("guest-check", "Guest networks", "warning", "1 of 2 guest networks verified", { incomplete: true })), "guest-test").state).toBe("unknown");
    expect(at(service("pms-service", up("pms-service", "Property system", "warning", "Connecting")), "pms").state).toBe("unknown");
    expect(at(service("security-service", up("security-service", "Traffic security", "unknown", "Inspection is off")), "threats").state).toBe("part");
    expect(at(service("security-service", up("security-service", "Traffic security", "down", "x")), "threats").state).toBe("bad");
  });
  it("asks for a kept network change, channels with a signal, a finished backup and a second administrator", () => {
    expect(at({ pending: true }, "change").state).toBe("bad");
    expect(at({ channels: { on: 40, off: ["News", "Sport"], unchecked: 3 } }, "channels")).toMatchObject({ state: "bad", now: "No signal on News and Sport" });
    expect(at({ channels: { on: 40, off: [], unchecked: 3 } }, "channels").state).toBe("unknown");
    expect(at({ backup: { lastSuccessAt: null, failing: false, verified: false } }, "backup").state).toBe("bad");
    expect(at({ backup: { ...good.backup!, verified: false } }, "restore").state).toBe("part");
    expect(at({ admins: 1 }, "admins").state).toBe("part");
    expect(at({ plans: 0 }, "plans").state).toBe("bad");
    expect(at({ lines: [] }, "spare-line").state).toBe("bad");
  });
});
