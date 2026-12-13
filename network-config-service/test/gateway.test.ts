import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gateway, firstBootPlan } from "../src/gateway.js";
import { checkPlan, upgrade } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones, defaultPortsConfig } from "../src/types.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";

function plan() {
  const c = upgrade(defaultPortsConfig(), zones);
  c.ports[0].staticWan = { address: "192.0.2.14/24", gateway: "192.0.2.1", dns: ["192.0.2.2"] };
  c.ports[1].subnet = "172.20.0.0/22";
  c.ports[2].vlanIds = [3600];
  c.ports[2].tags = [{ id: 3600, subnet: "192.168.10.0/24" }];
  Object.assign(c.ports[3], { role: "PMS", subnet: "10.15.0.0/24" });
  Object.assign(c.ports[5], {
    role: "IPTV",
    subnet: "10.50.0.0/23",
    internet: false,
    pool: { start: "10.50.0.10", end: "10.50.1.234", lease: 3600 },
  });
  c.routes = [{ destination: "10.99.0.0/24", portId: "port4", gateway: "10.15.0.2", metric: 10 }];
  c.rules = [
    { action: "accept", from: "port5", to: "port4", protocol: "tcp", port: 9000 },
    { action: "drop", from: "port2", to: "port1", protocol: "udp", port: 123 },
  ];
  return c;
}
describe("Gateway", () => {
  let dir: string;
  const run = vi.fn(async () => ({ stdout: "", stderr: "" }));
  const service = () =>
    new Gateway(
      {
        portsConfigPath: join(dir, "ports.json"),
        nftablesConfPath: join(dir, "gateway.nft"),
        networkdDir: join(dir, "networkd"),
      },
      zones,
      { run },
      { simulation: true, guestPath: "", timeoutMs: 120000 },
    );
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "gwtest-"));
    run.mockClear();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  });
  it("commissions three to six jacks with WAN, guest and a reachable management jack", () => {
    for (const count of [3, 4, 5, 6]) {
      const ids = Array.from({ length: count }, (_, i) => "port" + (i + 1));
      const config = firstBootPlan(ids, zones);
      expect(checkPlan(config)).toEqual([]);
      expect(config.ports.map((p) => p.portId)).toEqual(ids);
      expect(config.ports.find((p) => p.role === "CORPORATE")?.portId).toBe(
        count < 5 ? "port" + count : "port5",
      );
    }
    expect(() => firstBootPlan(["port2", "port3", "port4"], zones)).toThrow(/port map/);
  });
  it("stores a shared draft without touching live files and rejects stale writes", async () => {
    const g = service(),
      base = (await g.state()).base;
    const cmd = { action: "saveDraft", actor: "engineer", base, plan: plan() };
    expect((await g.run({ ...cmd, plan: {} })).status).toBe(400);
    expect((await g.run(cmd)).status).toBe(200);
    const saved = await service().state();
    expect(saved.base).toBe(base);
    expect(saved.draft).toMatchObject({ actor: "engineer", stale: false, plan: cmd.plan });
    expect(saved.history[0].event).toBe("Draft saved");
    expect((await g.run(cmd)).status).toBe(409);
    const draftId = saved.draft!.id;
    expect((await g.run({ ...cmd, draftId })).status).toBe(200);
    expect((await g.run({ ...cmd, action: "deleteDraft", draftId })).status).toBe(409);
    expect(
      (await g.run({ ...cmd, action: "deleteDraft", draftId: (await g.state()).draft!.id })).status,
    ).toBe(200);
    expect((await g.state()).draft).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });
  it("keeps a draft through rollback, clears it only on matching confirmation", async () => {
    const g = service(),
      base = (await g.state()).base;
    const cmd = { actor: "admin", base, plan: plan() };
    await g.run({ ...cmd, action: "saveDraft" });
    for (const action of ["revert", "confirm"]) {
      expect((await g.run({ ...cmd, action: "apply" })).status).toBe(200);
      const s = await g.state();
      expect((await g.run({ ...cmd, base: s.base, action: "saveDraft", draftId: s.draft!.id })).status).toBe(
        409,
      );
      expect((await g.run({ action, actor: "admin", base: s.base, changeId: s.pending!.id })).status).toBe(
        200,
      );
      expect(!!(await g.state()).draft).toBe(action === "revert");
    }
  });
  it("emits address, routes, VLANs, DHCP ranges and ordered firewall policy", () => {
    const c = plan();
    expect(checkPlan(c)).toEqual([]);
    const files = generateNetworkdFiles(c, zones);
    const file = (name: string) => files.find((f) => f.filename === name)!.content;
    expect(file("10-port1.network")).toContain("Gateway=192.0.2.1");
    expect(file("10-port2.network")).toContain("Address=172.20.0.1/22");
    expect(file("10-port4.network")).toContain("Destination=10.99.0.0/24");
    expect(file("10-port6.network")).toContain("PoolSize=481");
    expect(file("20-vlan3600.network")).toContain("Address=192.168.10.1/24");
    const nft = generateNftablesRuleset(c, zones);
    expect(nft).toContain(
      'iifname "port5" oifname "port4" ip saddr 10.10.40.0/24 ip daddr 10.15.0.0/24 tcp dport 9000 accept',
    );
    expect(nft).toContain('iifname "port6" ip protocol igmp');
    expect(nft.indexOf("udp dport 123 drop")).toBeLessThan(nft.indexOf("ip saddr 172.20.0.0/22 accept"));
    expect(nft).not.toContain("tcp dport 22 accept");
    expect(nft).not.toContain('iifname "port4" oifname "port1"');
  });
  it("accepts boards with three assigned ports", () => {
    const c = upgrade(defaultPortsConfig(), zones);
    c.ports = [c.ports[0], c.ports[1], c.ports[4]];
    expect(checkPlan(c)).toEqual([]);
    expect(generateNftablesRuleset(c, zones)).toContain("policy drop");
  });
  it("rejects overlapping networks, bad hops, pools, identifiers and unsafe service rules", () => {
    const c = plan();
    c.ports[3].subnet = "172.20.2.0/24";
    c.ports[5].pool!.start = "10.50.0.1";
    c.rules![0].from = "port2";
    const errors = checkPlan(c).join(" ");
    for (const part of ["overlaps", "Next hop", "DHCP", "Rule"]) expect(errors).toContain(part);
    c.ports[4].interfaceName = "../port5";
    expect(checkPlan(c).length).toBeGreaterThan(0);
  });
  it("requires a fresh revision, prevents concurrent writes and can revert a pending change", async () => {
    const g = service(),
      base = (await g.state()).base;
    const cmd = { actor: "operator", base, plan: plan() };
    expect((await g.run({ ...cmd, action: "preview" })).status).toBe(200);
    expect(run).not.toHaveBeenCalled();
    expect((await g.run({ ...cmd, action: "apply" })).status).toBe(200);
    expect((await g.run({ ...cmd, action: "apply" })).status).toBe(409);
    const changed = await g.state();
    expect((await g.run({ ...cmd, base: changed.base, action: "confirm", changeId: "old" })).status).toBe(
      409,
    );
    expect(
      (await g.run({ ...cmd, base: changed.base, action: "revert", changeId: changed.pending!.id })).status,
    ).toBe(200);
    expect((await g.state()).base).toBe(base);
  });
  it("restores on a failed command, expiry and service restart", async () => {
    const g = service(),
      base = (await g.state()).base;
    const cmd = { actor: "admin", action: "apply", base, plan: plan() };
    run.mockResolvedValueOnce({ stdout: "", stderr: "" }).mockRejectedValueOnce(Error("reload failed"));
    expect((await g.run(cmd)).status).toBe(500);
    expect((await g.state()).base).toBe(base);
    await g.run(cmd);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 125000);
    await g.recover();
    expect((await g.state()).base).toBe(base);
    await g.run(cmd);
    await service().startup();
    expect((await g.state()).base).toBe(base);
  });
  it("keeps a confirmed change across restart and attributes the confirmation", async () => {
    const g = service();
    await g.run({ action: "apply", actor: "tech", base: (await g.state()).base, plan: plan() });
    const changed = await g.state();
    await g.run({ action: "confirm", actor: "admin", base: changed.base, changeId: changed.pending!.id });
    await service().startup();
    const result = await g.state();
    expect(result.pending).toBeNull();
    expect(result.base).toBe(changed.base);
    expect(result.history[0]).toMatchObject({ actor: "admin", event: "Confirmed" });
  });
});
