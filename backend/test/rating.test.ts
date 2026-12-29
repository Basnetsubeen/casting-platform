import { describe, expect, it } from "vitest";
import { rate, reviewPolicies, type RatingInput } from "../src/rating.js";

const now = Date.parse("2026-12-25T10:00:00Z"), DAY = 86_400_000;
const ports = [
  { portId: "port1", role: "WAN" }, { portId: "port2", role: "HOTSPOT", subnet: "10.10.10.0/24" }, { portId: "port3", role: "CORPORATE", subnet: "10.10.20.0/24", name: "Staff" },
  { portId: "port4", role: "VLAN_TRUNK", tags: [{ id: 120, subnet: "10.10.30.0/24", name: "Cameras", service: "LAN" }] },
];
const good: RatingInput = {
  now, plan: { ports, rules: [] }, hits: {},
  security: { state: "running", policy: { threats: "block", autoIsolate: true, files: { port2: ["exe"] }, decoys: { port3: "10.10.20.9" }, habits: true, tls: { networks: ["port3"] } }, rules: { updated: now - DAY, error: null }, networks: [{ id: "port2", mayOpen: false }, { id: "port3", mayOpen: true }] },
  firewall: "drop", weakKey: false, unknownDevices: 0,
  users: [{ role: "ADMINISTRATOR", lastLoginAt: new Date(now - DAY), createdAt: new Date(now - 200 * DAY) }], email: true, logExport: true,
  backup: { lastSuccessAt: new Date(now - DAY / 2).toISOString(), failing: false, verified: true },
};
const state = (r: ReturnType<typeof rate>, id: string) => r.checks.find((c) => c.id === id)!.state;

describe("security rating", () => {
  it("gives a well kept hotel 100, and every check a page to fix it on", () => {
    const r = rate(good);
    expect(r).toMatchObject({ score: 100, grade: "A", unknown: 0 });
    expect(r.checks.every((c) => c.href.startsWith("/") && c.now)).toBe(true);
  });
  it("leaves out what it can't read instead of calling it good or bad", () => {
    const r = rate({ now, plan: null, hits: null, security: null, firewall: "unknown", weakKey: false, unknownDevices: null, users: null, email: true, logExport: null, backup: null });
    expect(r.checks.filter((c) => c.state === "unknown").length).toBe(r.unknown);
    expect(r.unknown).toBeGreaterThan(8);
    // Two good answers don't make a hotel safe.
    expect(r.score).toBeNull();
  });
  it("lowers the score by how much a problem matters, and puts the largest first", () => {
    const off = rate({ ...good, security: { ...good.security!, state: "off", policy: { ...good.security!.policy, threats: "off" } } });
    const mail = rate({ ...good, email: false });
    expect(off.score!).toBeLessThan(mail.score!);
    expect(mail.score!).toBeLessThan(100);
    const both = rate({ ...good, email: false, weakKey: true });
    expect(both.fix.map((c) => c.id).slice(0, 2)).toEqual(["key", "email"]);
    expect(both.fix[0].gain).toBeGreaterThan(both.fix[1].gain);
  });
  it("never shows a stopped inspection as protected", () => {
    expect(state(rate({ ...good, security: { ...good.security!, state: "down" } }), "threats")).toBe("bad");
    expect(state(rate({ ...good, security: { ...good.security!, policy: { ...good.security!.policy, threats: "watch" } } }), "threats")).toBe("part");
  });
  it("says what to do about inspection that is switched on but not running", () => {
    const threats = (state: string) => rate({ ...good, security: { ...good.security!, state: state as "down" } }).checks.find((c) => c.id === "threats")!;
    expect(threats("starting")).toMatchObject({ state: "unknown", now: "Starting" });
    expect(threats("down").fix).not.toContain("Turn on");
    expect(threats("off").fix).toContain("Turn on");
  });
  it("finds what is open to the whole internet", () => {
    const f = { name: "Cameras", port: 8443 };
    expect(state(rate({ ...good, plan: { ...good.plan!, forwards: [{ ...f, sources: ["203.0.113.4"] }] } }), "open")).toBe("good");
    expect(state(rate({ ...good, plan: { ...good.plan!, forwards: [f] } }), "open")).toBe("part");
    expect(state(rate({ ...good, plan: { ...good.plan!, forwards: [{ ...f, off: true }] } }), "open")).toBe("good");
    expect(state(rate({ ...good, plan: { ...good.plan!, forwards: [f] }, security: { ...good.security!, state: "off" } }), "open")).toBe("bad");
  });
  it("finds accounts nobody uses, but not ones made this week", () => {
    const users = [...good.users!, { role: "FRONT_DESK", lastLoginAt: null, createdAt: new Date(now - DAY) }];
    expect(state(rate({ ...good, users }), "accounts")).toBe("good");
    expect(state(rate({ ...good, users: [...users, { role: "FRONT_DESK", lastLoginAt: new Date(now - 120 * DAY), createdAt: new Date(now - 300 * DAY) }] }), "accounts")).toBe("part");
  });
});

describe("policy review", () => {
  const list = (rules: object[], hits: Record<number, { packets: number }> | null = null, more = {}) => reviewPolicies({ ports, rules, ...more } as never, hits).map((v) => [v.index, v.kind]);
  const base = { from: "port3", to: "vlan120", protocol: "tcp", port: 554, action: "accept" };
  it("keeps the fallback outside weekly hours and recognises a covered subset", () => {
    const timed={...base,window:{days:[1,2],start:540,end:1020}};
    expect(list([timed,base])).toEqual([]);
    expect(list([timed,{...base,window:{...timed.window,days:[2]}}])).toEqual([[1,"repeat"]]);
    expect(list([timed,{...base,window:{...timed.window,days:[3]}}])).toEqual([]);
  });
  it("finds policies an earlier one hides", () => {
    expect(list([{ from: "port3", to: "vlan120", protocol: "any", action: "drop" }, base])).toEqual([[1, "hidden"]]);
    expect(list([{ ...base, port: 500, portEnd: 600 }, base])).toEqual([[1, "repeat"]]);
  });
  it("does not call a wider, different or switched off policy hidden", () => {
    expect(list([base, { ...base, port: 500, portEnd: 600 }])).toEqual([]);
    expect(list([{ ...base, protocol: "udp" }, base])).toEqual([]);
    expect(list([{ ...base, off: true }, base])).toEqual([]);
    expect(list([{ ...base, port: undefined, protocol: "any", action: "drop", sourceList: "Office" }, base])).toEqual([]);
  });
  it("reads address lists", () => {
    const addressLists = [{ name: "All", entries: ["10.10.20.0/24"] }, { name: "One", entries: ["10.10.20.7"] }];
    expect(list([{ ...base, sourceList: "All" }, { ...base, sourceList: "One" }], null, { addressLists })).toEqual([[1, "repeat"]]);
    expect(list([{ ...base, sourceList: "One" }, { ...base, sourceList: "All" }], null, { addressLists })).toEqual([]);
  });
  it("finds policies that open everything, and ones nothing uses", () => {
    expect(list([{ from: "port3", to: "vlan120", protocol: "any", action: "accept" }])).toEqual([[0, "broad"]]);
    expect(list([base], { 0: { packets: 0 } })).toEqual([[0, "unused"]]);
    expect(list([base], { 0: { packets: 3 } })).toEqual([]);
    expect(list([base], null)).toEqual([]);
  });
});
