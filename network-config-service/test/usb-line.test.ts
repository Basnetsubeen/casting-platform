import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { describeChanges } from "../src/describe.js";
import { firstBootPlan, Gateway } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { LineLog } from "../src/lines.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as z, USB_PORT, type PortConfig, type PortsConfig } from "../src/types.js";
import { Uplinks } from "../src/uplinks.js";

const up = { target: "192.0.2.80", port: 443, weight: 1 };
const usb: PortConfig = { portId: USB_PORT, interfaceName: USB_PORT, name: "Backup over USB", role: "WAN", mode: "ACCESS", vlanIds: [], uplink: { ...up, tier: 2 } };
const fresh = () => firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], z);
function plan(): PortsConfig {
  const c = fresh();
  c.ports[0].uplink = { ...up, tier: 1 };
  c.ports.push(structuredClone(usb));
  return c;
}
const file = (c: PortsConfig) => generateNetworkdFiles(c, z).find((f) => f.filename === "10-port7.network")!.content;

it("takes a USB line as backup internet and nothing else", () => {
  expect(checkPlan(plan())).toEqual([]);
  const bad = (change: (p: PortConfig) => void) => { const c = plan(); change(c.ports[6]); return checkPlan(c).join(); };
  expect(bad((p) => { p.role = "SPARE"; delete p.uplink; })).toContain("automatic address");
  expect(bad((p) => { p.staticWan = { address: "198.51.100.2/28", gateway: "198.51.100.1", dns: ["9.9.9.9"] }; })).toContain("automatic address");
  expect(bad((p) => { Object.assign(p, { interfaceName: "pppoe7", pppoe: { user: "a", key: "a".repeat(32), dns: ["9.9.9.9"] } }); })).not.toBe("");
});
it("keeps an adapter nobody chose closed, and gives a chosen one a route of its own", () => {
  expect(file(fresh())).toMatch(/Name=port7[\s\S]*LinkLocalAddressing=no/);
  expect(file(fresh())).not.toMatch(/DHCP=|Address=|IPForward/);
  expect(generateNftablesRuleset(fresh(), z)).not.toContain("port7");
  expect(file(plan())).toMatch(/DHCP=ipv4[\s\S]*RouteTable=12407/);
  expect(generateNftablesRuleset(plan(), z)).toContain('oifname "port7" masquerade');
});
it("says what changes when the line is added and removed", () => {
  const was = fresh(), text = describeChanges(was, plan());
  expect(text.find((v) => v.includes("USB"))).toMatch(/^Add backup internet over USB\. Address from the provider, priority 2$/);
  expect(describeChanges(plan(), was)).toContain("Remove backup internet over USB");
});

let dir: string, gateway: Gateway;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "usb-"));
  // Off a real device no port is present, so the hotel's own six are played by the test.
  gateway = new Gateway({ networkdDir: join(dir, "network"), nftablesConfPath: join(dir, "nft"), portsConfigPath: join(dir, "ports.json") }, z,
    { run: async () => ({ stdout: "", stderr: "" }) }, { simulation: true, guestPath: join(dir, "guest"), vpnKeyPath: join(dir, "vpn"), tunnelKeysPath: join(dir, "keys") });
});
afterEach(async () => { gateway.close(); await rm(dir, { recursive: true }); });
const ask = async (action: string, more: object = {}) => gateway.run({ action, actor: "Sam", base: (await gateway.state()).base, ...more }) as Promise<{ status: number; body: any }>;
it("adds and removes the line, although the list of ports on the box stays the same", async () => {
  await writeFile(join(dir, "ports.json"), JSON.stringify(fresh()));
  const state = await gateway.state();
  expect(state.config.ports).toHaveLength(6);
  // Shown as connected, so the console can offer it.
  expect(state.ports.map((p) => p.portId)).toContain(USB_PORT);
  const added = await ask("apply", { plan: plan() });
  expect(added.status).toBe(200);
  expect((await ask("confirm", { changeId: added.body.pending.id })).status).toBe(200);
  expect((await gateway.state()).config.ports.at(-1)).toMatchObject({ portId: USB_PORT, role: "WAN" });
  expect((await ask("apply", { plan: fresh() })).status).toBe(200);
  expect((await gateway.state()).config.ports).toHaveLength(6);
});
it("keeps the line while nothing is plugged in", async () => {
  await writeFile(join(dir, "ports.json"), JSON.stringify(plan()));
  const real = new Gateway({ networkdDir: join(dir, "network"), nftablesConfPath: join(dir, "nft"), portsConfigPath: join(dir, "ports.json") }, z,
    { run: async () => ({ stdout: "[]", stderr: "" }) }, { simulation: false, guestPath: join(dir, "guest"), pairSocket: join(dir, "none"), multicastPath: join(dir, "none") });
  const state = await real.state(); real.close();
  expect(state.config.ports.map((p) => p.portId)).toEqual([USB_PORT]);
  expect(state.ports.find((p) => p.portId === USB_PORT)).toMatchObject({ present: false });
});

it("asks a waiting USB line rarely, because each check costs mobile data, and often once it matters", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const c = plan(), asked: string[][] = [], dead = new Set<string>();
    const run = async (_: string, a: string[]) => ({ stderr: "", stdout: a.includes("addr") ? JSON.stringify(["port1", "port7"].map((ifname, i) => ({ ifname, addr_info: [{ local: `192.168.${i}.20`, scope: "global" }] })))
      : a.includes("route") && a.includes("-j") ? JSON.stringify([["port1", "12401"], ["port7", "12407"]].map(([dev, table], i) => ({ dst: "default", gateway: `192.168.${i}.1`, dev, table }))) : "" });
    const lines = new Uplinks({ run }, async (ports) => { asked.push(ports.map((p) => p.portId)); return ports.map((p) => (dead.has(p.portId) ? null : 10)); }, 0);
    const tick = async (n: number) => { asked.length = 0; for (let i = 0; i < n; i++) { await lines.refresh(c); vi.advanceTimersByTime(250); } return asked.filter((a) => a.includes(USB_PORT)).length; };
    await tick(4);
    expect(await tick(80)).toBe(2);
    expect(lines.snapshot().links).toMatchObject([{ id: "port1", active: true }, { id: USB_PORT, healthy: true, active: false }]);
    dead.add("port1"); await tick(2);
    expect(lines.snapshot().links[1]).toMatchObject({ active: true });
    expect(await tick(20)).toBe(20);
    // A missed answer is asked about again at once.
    dead.delete("port1"); await tick(8); dead.add(USB_PORT); await tick(45);
    expect(lines.snapshot().links[1]).toMatchObject({ healthy: false });
  } finally { vi.useRealTimers(); }
});
it("replaces the rules of a USB line when lines change, and leaves none behind", async () => {
  const c = plan(), dead = new Set<string>(), policy = new Map<string, string>();
  const run = async (_: string, a: string[]) => {
    if (a.includes("rule") && a.includes("add")) {
      if (policy.has(a[4])) throw Error("RTNETLINK answers: File exists");
      policy.set(a[4], a.slice(3).join(" "));
    }
    if (a.includes("rule") && a.includes("del")) policy.delete(a[4]);
    return { stderr: "", stdout: a.includes("rule") ? [...policy.values()].join("\n")
      : a.includes("addr") ? JSON.stringify(["port1", "port7"].map((ifname, i) => ({ ifname, addr_info: [{ local: `192.168.${i}.20`, scope: "global" }] })))
      : a.includes("route") && a.includes("-j") ? JSON.stringify([["port1", "12401"], ["port7", "12407"]].map(([dev, table], i) => ({ dst: "default", gateway: `192.168.${i}.1`, dev, table }))) : "" };
  };
  const lines = new Uplinks({ run }, async (ports) => ports.map((p) => (dead.has(p.portId) ? null : 10)), 0);
  const tick = async (n: number) => { for (let i = 0; i < n; i++) await lines.refresh(c); expect(lines.snapshot().error).toBeNull(); return [...policy.keys()].sort(); };
  const both = ["12300", "12311", "12317", "12321", "12327"];
  expect(await tick(2)).toEqual(both);
  dead.add("port1"); expect(await tick(3)).not.toContain("12311");
  dead.clear(); expect(await tick(5)).toEqual(both);
  await lines.refresh(fresh());
  expect([...policy.keys()]).toEqual([]);
});
it("leaves the USB line out of the nightly speed test", async () => {
  const tested: (string | null)[] = [], night = new Date(2026, 5, 1, 1, 59).getTime();
  let now = night;
  const log = new LineLog({ file: join(dir, "lines.json"), counters: async () => null, take: () => new Map(), hold: (id) => { if (id) tested.push(id); }, test: async () => ({ down: 1, up: 1 }), now: () => now });
  await log.nightly(true);
  for (let i = 0; i < 240; i++) { now += 60_000; await log.record(plan()); await new Promise((r) => setImmediate(r)); }
  expect(tested).toEqual(["port1"]);
});
