import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Gateway, firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

const six = ["port1", "port2", "port3", "port4", "port5", "port6"];
const fresh = () => firstBootPlan(six, zones);
const role = (c: PortsConfig, name: string) => c.ports.find((p) => p.role === name)?.portId;

describe("management port", () => {
  it("takes the last spare port on a new appliance, and none when every port has a job", () => {
    expect(role(fresh(), "MGMT")).toBe("port6");
    expect(role(firstBootPlan(six.slice(0, 4), zones), "MGMT")).toBeUndefined();
    expect(checkPlan(fresh())).toEqual([]);
  });

  it("has one fixed address, so nothing on the port can be misconfigured", () => {
    const with2 = fresh();
    with2.ports[3].role = "MGMT";
    expect(checkPlan(with2)).toContain("Only one management port is supported");
    const custom = fresh();
    custom.ports[5].subnet = "10.1.1.0/24";
    expect(checkPlan(custom).join()).toContain("port6 · Incompatible settings for MGMT");
    const clash = fresh();
    clash.ports[4].subnet = "10.254.254.0/24";
    expect(checkPlan(clash).join()).toMatch(/overlaps/);
  });

  it("gives a laptop an address without taking over its internet", () => {
    const file = generateNetworkdFiles(fresh(), zones).find((f) => f.filename === "10-port6.network")!.content;
    for (const line of ["Address=10.254.254.1/24", "DHCPServer=yes", "EmitRouter=no", "EmitDNS=no", "PoolOffset=10", "PoolSize=40", "ConfigureWithoutCarrier=yes"])
      expect(file.split("\n")).toContain(line);
  });

  it("reaches the appliance only, never a hotel network or the internet", () => {
    const rules = generateNftablesRuleset(fresh(), zones);
    const own = rules.split("\n").filter((l) => l.includes('"port6"')).map((l) => l.trim());
    expect(own).toEqual([
      'iifname "port6" udp dport 67 accept comment "Management port DHCP"',
      'iifname "port6" ip saddr 10.254.254.0/24 tcp dport { 22, 80 } accept comment "Management port: SSH and status page"',
      'iifname "port6" icmp type echo-request accept',
      'iifname "port6" meta l4proto tcp ct status dnat ct original proto-dst { 3000, 4000 } accept comment "Management port -> staff console"',
    ]);
  });

  it("listens for the name of the switch on every port", () => {
    const files = generateNetworkdFiles(fresh(), zones).filter((f) => f.filename !== "10-port7.network" && f.filename.startsWith("10-"));
    expect(files).toHaveLength(6);
    for (const f of files) expect(f.content).toContain("[Network]\nLLDP=yes\n");
  });
});

describe("factory ports", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "mgmt-")); });
  afterEach(() => rm(dir, { recursive: true, force: true }));
  const service = () => new Gateway(
    { networkdDir: join(dir, "network"), nftablesConfPath: join(dir, "nftables.conf"), portsConfigPath: join(dir, "ports.json") },
    zones, { run: async () => ({ stdout: "", stderr: "" }) }, { simulation: true, guestPath: join(dir, "guest.json") });

  it("come back as a trial change that is undone unless someone keeps it", async () => {
    const g = service();
    let state = await g.state();
    const plan = fresh();
    plan.ports[1].subnet = "172.20.0.0/22";
    const applied = await g.run({ action: "apply", actor: "t", base: state.base, plan });
    const id = (applied.body as typeof state).pending!.id;
    await g.run({ action: "confirm", actor: "t", base: (applied.body as typeof state).base, changeId: id });

    state = await g.state();
    const reset = await g.run({ action: "factory", actor: "Console port", base: state.base });
    expect(reset.status).toBe(200);
    const after = reset.body as typeof state;
    expect(after.config.ports[1].subnet).toBe("10.10.20.0/24");
    expect(after.pending).toMatchObject({ actor: "Console port" });
    await g.run({ action: "revert", actor: "Console port", base: after.base, changeId: after.pending!.id });
    expect((await g.state()).config.ports[1].subnet).toBe("172.20.0.0/22");
  });
});
