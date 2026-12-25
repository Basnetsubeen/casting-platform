import { describe, expect, test } from "vitest";
import { evaluate, type Inputs } from "../src/health.js";

const now = 1_800_000_000_000;
const services = Object.fromEntries(["casting-proxy", "network-config-service", "device-manager", "portal-service", "iptv-probe", "iptv-hls", "pms-service",
  "backend", "cms", "tv-landing", "dnsmasq", "nftables", "systemd-networkd"].map((n) => [n, { ok: true }])) as Record<string, { ok: boolean; incident?: number }>;
const report = { at: now / 1000 - 20, maintenance: false, services, resources: { memoryFree: 60, diskFree: 70, confirmed: true }, security: { firewall: "drop", changed: 0, suspicious: 0 } };
const good: Inputs = { now, uptime: 86_400, settled: true, locating: false, report, pendingChange: false, inspection: null, pair: null, ports: [], internet: "ok", heat: [] };
const state = (change: Partial<Inputs>) => evaluate({ ...good, ...change });
const service = (name: string) => ({ ...report, services: { ...services, [name]: { ok: false, incident: 1 } } });
const port = (id: string, role: string, level?: "fault" | "attention") => ({ id, role, light: (level ? "lost" : "ok") as "lost" | "ok", level, text: "No cable or link", fix: "Check it." });

describe("the one status light", () => {
  test("is healthy only when everything was checked", () => {
    expect(state({})).toEqual({ state: "healthy", problems: [] });
    expect(state({ report: null }).state).toBe("unknown");
    expect(state({ report: { ...report, at: now / 1000 - 200 } }).state).toBe("unknown");
    expect(state({ internet: "unknown" }).state).toBe("unknown");
  });
  test("separates guests affected, no internet and a warning", () => {
    expect(state({ report: service("portal-service") })).toMatchObject({ state: "fault", problems: [{ what: "Guest Wi-Fi has stopped" }] });
    expect(state({ report: service("cms") }).state).toBe("attention");
    expect(state({ internet: "down" }).state).toBe("offline");
    expect(state({ internet: "names" }).state).toBe("offline");
    expect(state({ ports: [port("port3", "VLAN_TRUNK", "fault")] })).toMatchObject({ state: "fault", problems: [{ port: "port3" }] });
  });
  test("one failed check is not a fault yet", () =>
    expect(state({ report: { ...report, services: { ...services, backend: { ok: false } } } }).state).toBe("healthy"));
  test("a break-in sign outranks a fault", () => {
    const tampered = { ...service("backend"), security: { firewall: "changed", changed: 0, suspicious: 0 } };
    expect(state({ report: tampered }).state).toBe("alarm");
    expect(state({ report: { ...report, security: { firewall: "drop", changed: 0, suspicious: 1 } } }).state).toBe("alarm");
    expect(state({ report: { ...report, security: { firewall: "drop", changed: 2, suspicious: 0 } } }).state).toBe("attention");
  });
  test("failures while starting are expected, but not for ever", () => {
    const early = { settled: false, uptime: 90, report: null, internet: "unknown" as const };
    expect(state(early).state).toBe("starting");
    expect(state({ ...early, uptime: 700 }).state).toBe("unknown");
    expect(state({ settled: false, uptime: 90 }).state).toBe("healthy");
  });
  test("says when it must not be unplugged", () => {
    expect(state({ pendingChange: true }).state).toBe("working");
    expect(state({ report: { ...report, resources: { ...report.resources, confirmed: false } } }).state).toBe("working");
    expect(state({ report: { ...report, resources: { ...report.resources, confirmed: null } } }).state).toBe("healthy");
  });
  test("finding the device wins over everything, and the problems stay listed", () =>
    expect(state({ locating: true, internet: "down" })).toMatchObject({ state: "locate", problems: [{ id: "internet" }] }));
  test("watches heat, memory and storage", () => {
    expect(state({ heat: [{ name: "Processor", celsius: 96, limit: 100 }] }).state).toBe("attention");
    expect(state({ heat: [{ name: "Processor", celsius: 101, limit: 100 }] }).state).toBe("fault");
    expect(state({ report: { ...report, resources: { ...report.resources, diskFree: 4 } } }).problems[0].what).toBe("Storage is nearly full");
  });
  test("says when the spare can't take over, and nothing when it can", () => {
    const pair = { paired: true, role: "active", ready: true, problem: null, why: "", note: "", partner: {} };
    expect(state({ pair }).state).toBe("healthy");
    expect(state({ pair: { ...pair, problem: "The spare has no hotel network cable." } })).toMatchObject({ state: "attention", problems: [{ id: "pair", fix: "The spare has no hotel network cable." }] });
    expect(state({ pair: null, ports: [port("port4", "PAIR")] })).toMatchObject({ state: "attention", problems: [{ id: "pair" }] });
    expect(state({ pair: { paired: false }, ports: [port("port4", "PAIR")] }).state).toBe("healthy");
  });
  test("a spare has its own light, because nothing else runs on it", () => {
    const quiet = { report: null, internet: "unknown" as const }, pair = { paired: true, role: "spare", ready: true, problem: null, why: "", note: "", partner: {} };
    expect(state({ ...quiet, pair })).toEqual({ state: "standby", problems: [] });
    expect(state({ ...quiet, pair, heat: [{ name: "Processor", celsius: 101, limit: 100 }] }).state).toBe("fault");
    expect(state({ ...quiet, pair: { ...pair, ready: false, note: "Copying the database." } })).toMatchObject({ state: "attention", problems: [{ fix: "Copying the database." }] });
    // Nobody answers and it did not take over by itself: a person has to decide.
    expect(state({ ...quiet, pair: { ...pair, partner: null, why: "The cable went first." } })).toMatchObject({ state: "fault", problems: [{ fix: expect.stringMatching(/The cable went first.*choose 6/s) }] });
    expect(state({ ...quiet, pair: { ...pair, role: "listen", partner: null } }).state).toBe("starting");
    expect(state({ ...quiet, pair: { ...pair, role: "removed" } }).state).toBe("attention");
  });
  test("a missing internet cable is one problem, not two", () => {
    const r = state({ internet: "down", ports: [port("port1", "WAN", "attention")] });
    expect(r.state).toBe("offline");
    expect(r.problems.map((p) => p.id)).toEqual(["port:port1"]);
  });
  test("says when an update did not hold, and stays quiet about one on its way", () => {
    const update = { step: "returned", version: "1.4.0", problem: "1.4.0 did not pass its checks.", percent: null, restart: null, release: "1.3.0", at: now };
    expect(state({ update })).toMatchObject({ state: "attention", problems: [{ id: "update", what: "The update to 1.4.0 was not kept" }] });
    for (const step of ["downloading", "waiting", "done", "paired"]) expect(state({ update: { ...update, step } }).state).toBe("healthy");
  });
});
