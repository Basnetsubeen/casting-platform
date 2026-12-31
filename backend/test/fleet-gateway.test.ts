import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { gateway, gatewaySample, type Gateway } from "../src/fleet/gateway.js";
import { diagnose, patterns, type Row } from "../src/fleet/diagnose.js";
import { registerFleet } from "../src/fleet/routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const now = Date.UTC(2026, 11, 23, 10, 30);
const HOUR = 3_600_000;
const sockets: Gateway["ports"] = [
  { id: "port1", role: "WAN", light: "ok", speed: 2500, devices: 0, mbpsIn: 90, mbpsOut: 20 },
  { id: "port2", role: "HOTSPOT", light: "ok", speed: 2500, devices: 80, mbpsIn: 40, mbpsOut: 80 },
  { id: "port3", role: "VLAN_TRUNK", light: "ok", speed: 1000, devices: 60, mbpsIn: 5, mbpsOut: 50 },
];
const hours = (failed = 0, ms: number | null = 20) => Array.from({ length: 24 }, (_, i) => ({ at: now - (23 - i) * HOUR, checks: 120, failed: i > 20 ? failed : 0, ms: i > 20 ? ms : 20 }));
const good: Gateway = { at: now - 5000, light: "healthy", internet: "ok", latencyMs: 20, hours: hours(), ports: sockets, uplinks: [], problems: [], heat: [],
  uptimeSeconds: 90_000, release: "1.4.0", changedAt: null, pendingChange: false, inspection: { state: "running", threats: "watch", infected: 0, isolated: 0 } };
const site = (id: string, change: Partial<Gateway> | null = {}, row: Partial<Row> = {}): Row =>
  ({ id, name: "Hotel " + id, region: "North", simulated: false, received: new Date(now - 10_000), gateway: change && { ...good, ...change }, ...row });
const keys = (r: Row) => diagnose(r, now).findings.map((f) => f.key);

describe("gateway report", () => {
  const device = { light: { state: "fault" }, checkedAt: now, uptimeSeconds: 50, release: "1.4.0",
    internet: { state: "ok", latencyMs: 12, history: [{ at: now, checks: 20, failed: 1, ms: 10 }, { at: now + 600_000, checks: 10, failed: 0, ms: 40 }] },
    problems: [{ id: "port:port3", level: "fault", what: "Port 3", fix: "Check", port: "port3" }, { id: "something:new", level: "attention", what: "x", fix: "y" }],
    ports: [{ ...sockets[2], light: "lost", cause: "lost", text: "No cable", neighbour: { device: "Lobby switch 10.1.2.3", port: "Gi1", description: "" }, module: null }],
    heat: [{ name: "Processor", celsius: 50, limit: 100 }] };
  const network = { pending: null, uplinks: { links: [{ id: "port1", healthy: true, active: true, latency: 9.6, successes: 3, failures: 0, checked: now }] },
    history: [{ time: 5, event: "Draft saved", actor: "sam" }, { time: 4, event: "Confirmed", actor: "sam" }], config: { ports: [{ subnet: "10.10.20.0/24" }] } };
  const security = { state: "running", policy: { threats: "block" }, infected: 1, isolated: [{ mac: "aa:bb:cc:00:00:01", ip: "10.10.20.9" }] };
  const read = async (s: string) => ({ device, network, security })[s];

  it("reports relay outages separately from healthy ISP probes without sharing path data", async () => {
    const sample = (relay?: unknown) => gatewaySample(async s => s === "network"
      ? {...network, relayExpected: true, relay} : read(s), () => now);
    const pair = {at:now, active:0, ready:true, paths:[true,true,false,false].map(healthy => ({healthy, address:"secret"}))};
    const partial = await sample(pair);
    expect(partial?.relayCheck).toBe("degraded");
    expect(partial?.wanCheck).toBeUndefined();
    expect(JSON.stringify(partial)).not.toContain("secret");
    expect(keys(site("a",partial))).toContain("relay-risk");
    expect(keys(site("a",await sample({...pair,ready:false})))).toContain("relay-down");
    expect((await sample())?.relayCheck).toBe("stale");
    expect((await sample({...pair,at:now-3001}))?.relayCheck).toBe("stale");
    expect((await sample({...pair,active:5,paths:Array(6).fill({healthy:true})}))?.relayCheck).toBeUndefined();
    expect((await sample({...pair,paths:Array(5).fill({healthy:true})}))?.relayCheck).toBe("stale");
    expect((await sample({...pair,paths:Array(4).fill({healthy:true})}))?.relayCheck).toBeUndefined();
  });

  it("carries numbers and fixed words only, never addresses, switch names or staff names", async () => {
    const made = await gatewaySample(read, () => now);
    expect(made).toMatchObject({ light: "fault", problems: [{ id: "port:port3", level: "fault" }], hours: [{ checks: 30, failed: 1, ms: 20 }],
      uplinks: [{ id: "port1", latencyMs: 10 }], changedAt: 4, inspection: { infected: 1, isolated: 1 } });
    expect(JSON.stringify(made)).not.toMatch(/10\.|aa:bb|Lobby|sam/);
    expect(gateway.safeParse({ ...made, note: "hello" }).success).toBe(false);
  });
  it("rejects stale WAN evidence and accounts for centrally enforced threat rules", async () => {
    const made = await gatewaySample(async s => s === "security" ?
      {...security, policy:{threats:"off"}, standard:{threats:"block"}, rules:{count:1000,updated:now-49*HOUR}} :
      read(s), () => now+16000);
    expect(made).toMatchObject({uplinks:[],wanCheck:"stale",ruleCheck:"stale",inspection:{threats:"block"}});
    expect(keys(site("a",made))).toEqual(expect.arrayContaining(["wan-check","rule-check"]));
  });
  it.each([
    ["partial", { traffic: { loaded: 150, failed: 0 }, ruleShortfall: 152, reloadUnconfirmed: true }],
    ["empty", { traffic: { loaded: 0, failed: 0 } }],
    ["reload", { reloadUnconfirmed: true }],
    ["rejected", { traffic: { loaded: 150, failed: 2 }, reloadUnconfirmed: true }],
  ] as const)("diagnoses %s even with a fresh rules download", async (problem, engine) => {
    const made = await gatewaySample(async s => s === "security" ?
      { ...security, rules: { count: 152, updated: now }, ...engine } : read(s), () => now);
    const report = gateway.parse(made);
    expect(report.ruleCheck).toBe(problem);
    expect(keys(site("a", report))).toContain("rule-check");
  });
  it("still reports when one service is down, and says nothing when the device can't tell", async () => {
    const without = (name: string) => gatewaySample(async (s) => { if (s === name) throw Error("down"); return read(s); });
    expect(await without("security")).toMatchObject({ inspection: null });
    expect(await without("network")).toMatchObject({ uplinks: [], changedAt: null });
    expect(await without("device")).toBeUndefined();
  });
});

describe("diagnosis", () => {
  it("finds nothing wrong with a healthy hotel", () => expect(diagnose(site("a"), now)).toMatchObject({ state: "healthy", findings: [] }));

  it("names the cable, not the internet, when the internet cable is out", () => {
    const found = diagnose(site("a", { light: "fault", internet: "down", problems: [{ id: "port:port1", level: "attention" }, { id: "internet", level: "offline" }],
      ports: [{ ...sockets[0], light: "lost", cause: "lost" }, sockets[1]] }), now).findings;
    expect(found[0]).toMatchObject({ key: "port-lost", level: "urgent", port: "port1" });
    expect(found.find((f) => f.key === "internet-down")).toMatchObject({ explainedBy: found[0].id });
  });

  it("warns about an unreliable or slow line while it still works", () => {
    expect(diagnose(site("a", { hours: hours(12) }), now).findings[0]).toMatchObject({ key: "internet-unstable", level: "soon", because: [expect.stringContaining("10%")] });
    expect(keys(site("a", { hours: hours(0, 180) }))).toEqual(["internet-slow"]);
    expect(keys(site("a", { hours: hours(0, 35) }))).toEqual([]);
  });

  it("says when the backup line carries the hotel", () =>
    expect(keys(site("a", { uplinks: [{ id: "port1", healthy: false, active: false, latencyMs: null }, { id: "port4", healthy: true, active: true, latencyMs: 30 }] }))).toEqual(["backup-line"]));

  it("points at a recent settings change", () => {
    const found = diagnose(site("a", { changedAt: now - 20 * 60_000, internet: "names", problems: [{ id: "internet", level: "offline" }] }), now).findings;
    expect(found[0].because.join(" ")).toContain("changed 20 minutes ago");
    expect(diagnose(site("a", { changedAt: now - 20 * 60_000 }), now).findings).toEqual([]);
    const cable = diagnose(site("a", { changedAt: now - 20 * 60_000, internet: "down", problems: [{ id: "port:port1", level: "attention" }, { id: "internet", level: "offline" }] }), now).findings;
    expect(JSON.stringify(cable)).not.toContain("changed 20 minutes");
  });

  it("puts a possible break-in first", () =>
    expect(keys(site("a", { problems: [{ id: "service:portal-service", level: "fault" }, { id: "program", level: "alarm" }] }))).toEqual(["program", "service"]));
  it("reports a spare device that can't take over", () =>
    expect(keys(site("a", { problems: [{ id: "pair", level: "attention" }], ports: [{ ...sockets[0], role: "PAIR" }] }))).toEqual(["pair"]));

  it("treats a silent hotel as silent, and uses its last readings as a hint only", () => {
    const quiet = { received: new Date(now - 40 * 60_000) };
    const found = diagnose(site("a", { at: now - 40 * 60_000, hours: hours(60), problems: [{ id: "disk", level: "attention" }] }, quiet), now);
    expect(found.state).toBe("silent");
    expect(found.findings).toHaveLength(1);
    expect(found.findings[0]).toMatchObject({ key: "silent", level: "urgent" });
    expect(found.findings[0].because.join(" ")).toMatch(/40 minutes.*failing/);
  });

  it("never calls missing readings healthy", () => {
    expect(diagnose(site("a", null), now)).toMatchObject({ state: "unknown", findings: [] });
    expect(diagnose(site("a", { at: now - HOUR }), now).state).toBe("unknown");
    expect(diagnose(site("a", {}, { received: null }), now).state).toBe("unknown");
  });
});

describe("patterns across hotels", () => {
  const look = (rows: Row[]) => patterns(rows, rows.map((r) => diagnose(r, now)), now);
  const down: Partial<Gateway> = { internet: "down", light: "offline", problems: [{ id: "internet", level: "offline" }] };

  it("suspects the provider when several hotels in a region lose the internet together", () => {
    const rows = [site("a", down), site("b", {}, { received: new Date(now - 10 * 60_000) }), site("c", {}, { region: "South" }), site("d", {}, { region: "South" })];
    expect(look(rows)).toEqual([expect.objectContaining({ key: "region", region: "North", hotels: ["a", "b"] })]);
    expect(look([site("a", down), ...["b", "c", "d", "e"].map((id) => site(id))])).toEqual([]);
  });
  it("suspects the hub's own connection when every hotel went silent at once", () =>
    expect(look(["a", "b", "c"].map((id) => site(id, {}, { received: new Date(now - 10 * 60_000) })))[0]).toMatchObject({ key: "hub" }));
  it("suspects a version when only hotels on it have the same fault", () => {
    const stopped: Partial<Gateway> = { release: "1.5.0", light: "fault", problems: [{ id: "service:portal-service", level: "fault" }] };
    const rows = [...["a", "b", "c"].map((id, i) => site(id, stopped, { region: "R" + i })), ...["d", "e", "f"].map((id, i) => site(id, {}, { region: "R" + i }))];
    expect(look(rows)).toEqual([expect.objectContaining({ key: "release", release: "1.5.0", hotels: ["a", "b", "c"] })]);
  });
  it("carries no hotel or region name in the wording", () => expect(JSON.stringify(look([site("a", down), site("b", down)]).map((p) => [p.title, p.detail]))).not.toMatch(/North|Hotel a/));
});

const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("stores a gateway report and shows it only on the engineer’s list", async () => {
  expect(new URL(url!).hostname + new URL(url!).pathname).toBe("127.0.0.1/fleet_scope_test");
  const db = new PrismaClient({ datasourceUrl: url }), id = "gw-" + randomUUID().slice(0, 8);
  const { app, tokenFor, store } = await buildTestApp((a) => registerFleet(a, db));
  try {
    const admin = await tokenFor("ADMINISTRATOR"), tech = await tokenFor("IT_TECHNICIAN");
    const made = await app.inject({ method: "POST", url: "/api/fleet/hotels", headers: bearer(admin.token), payload: { id, name: "Gateway QA", region: "APAC", brand: "Harbour Grand" } });
    const send = (gw: object) => app.inject({ method: "POST", url: "/api/fleet/report/" + id, headers: bearer(made.json().key),
      payload: { version: 1, captured: new Date().toISOString(), gateway: gw, rooms: [], controls: [], devices: [] } });
    const report = { ...good, at: Date.now(), hours: [], light: "offline", internet: "down", problems: [{ id: "internet", level: "offline" }] };
    const list = async (token: string) => (await app.inject({ url: "/api/fleet/hotels/portfolio/gateways?q=" + id, headers: bearer(token) })).json();
    expect((await list(tech.token)).rows[0]).toMatchObject({ state: "unknown", gateway: null });
    const res = await send(report);
    expect([res.statusCode, res.headers["x-fleet-gateway"]]).toEqual([204, "1"]);
    expect((await send({ ...report, note: "hi" })).statusCode).toBe(400);
    expect((await list(tech.token)).rows[0]).toMatchObject({ id, state: "offline", findings: [{ key: "internet-down" }] });
    expect((await app.inject({ url: "/api/fleet/hotels/" + id, headers: bearer(admin.token) })).json().healthReport).not.toHaveProperty("gateway");
    expect(res.headers["x-fleet-relay"]).toBe("1");
    const paired = { ...good, at:Date.now(), hours:[], relayCheck:"offline" };
    expect((await send(paired)).statusCode).toBe(204);
    expect((await list(tech.token)).rows[0].findings).toContainEqual(
      expect.objectContaining({ key:"relay-down", level:"urgent" }));
    expect((await send({...paired,relayCheck:"arbitrary"})).statusCode).toBe(400);
    await store.update(tech.user.id, { fleetBrands: ["Mantra"] });
    expect(await list(tech.token)).toMatchObject({ total: 0, rows: [] });
  } finally {
    await db.auditEvent.deleteMany({ where: { target: { startsWith: id } } });
    await db.fleetHotel.deleteMany({ where: { id } });
    await app.close();
    await db.$disconnect();
  }
});
