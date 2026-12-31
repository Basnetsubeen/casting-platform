import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  it("reserves guest DHCP for dnsmasq and limits passthrough to external hosts", () => {
    const c = plan();
    c.ports[1].pool = { start: "172.20.0.5", end: "172.20.1.15", lease: 3600 };
    c.ports[1].preAuthHttps = ["8.8.8.8"];
    expect(checkPlan(c)).toEqual([]);
    expect(
      generateNetworkdFiles(c, zones).find((f) => f.filename === "10-port2.network")!.content,
    ).not.toContain("DHCPServer");
    for (const bad of [
      "169.254.169.254",
      "10.15.0.10",
      "192.168.0.1",
      "127.0.0.1",
      "0.0.0.0",
      "100.64.1.1",
      "172.31.1.1",
      "224.0.0.1",
      "8.8.8.8/24",
    ]) {
      c.ports[1].preAuthHttps = [bad];
      expect(checkPlan(c).length).toBeGreaterThan(0);
    }
  });
  it("accepts websites by name and hotel DNS on guest networks only", () => {
    const c = plan();
    c.ports[1].preAuthSites = ["login.example.com"];
    c.guestDns = { servers: ["9.9.9.9"], names: [{ name: "tv.hotel.example", address: "10.50.0.5" }] };
    expect(checkPlan(c)).toEqual([]);
    for (const bad of ["example", "*.example.com", "a.example.com/x", "a.example.com\nserver=1.1.1.1", "A.example.com", ""]) {
      c.ports[1].preAuthSites = [bad];
      expect(checkPlan(c).length).toBeGreaterThan(0);
    }
    c.ports[1].preAuthSites = ["a.example.com", "a.example.com"];
    expect(checkPlan(c).length).toBeGreaterThan(0);
    // Staff read these messages, so they name the field on screen.
    c.ports[1].preAuthSites = ["a.example.com", "https://b.example.com/x"];
    c.guestDns = { names: [{ name: "tv.hotel.example", address: "10.10.40.300" }] };
    expect(checkPlan(c).map((m) => m.split(" · ")[0])).toEqual(["Port 2 website 2", "Guest DNS hotel name 1 address"]);
    delete c.guestDns;
    delete c.ports[1].preAuthSites;
    c.ports[5].preAuthSites = ["a.example.com"];
    expect(checkPlan(c).length).toBeGreaterThan(0);
    delete c.ports[5].preAuthSites;
    c.guestDns = { names: [{ name: "a.example.com", address: "10.0.0.5" }, { name: "a.example.com", address: "10.0.0.6" }] };
    expect(checkPlan(c).length).toBeGreaterThan(0);
    c.guestDns = { servers: ["127.0.0.1"] };
    expect(checkPlan(c).length).toBeGreaterThan(0);
  });
  it("keeps VLAN scopes independent and confines list-based exceptions", () => {
    const c = plan(),
      trunk = c.ports[2];
    trunk.vlanIds.push(3601);
    trunk.tags!.push({
      id: 3601,
      subnet: "10.112.0.0/24",
      pool: { start: "10.112.0.10", end: "10.112.0.19", lease: 7200 },
    });
    c.addressLists = [{ name: "PMS", entries: ["10.15.0.7", "10.15.0.16/28"] }];
    c.rules![0].destinationList = "PMS";
    c.routes![0].alternate = "10.15.0.3";
    expect(checkPlan(c)).toEqual([]);
    const file = (name: string) =>
      generateNetworkdFiles(c, zones).find((f) => f.filename === name + ".network")!.content;
    expect(file("20-vlan3601")).toContain("PoolOffset=10\nPoolSize=10\nDefaultLeaseTimeSec=7200");
    expect(file("20-vlan3600")).not.toContain("DHCPServer");
    expect(file("10-port4")).toContain("MultiPathRoute=10.15.0.2@port4 1\nMultiPathRoute=10.15.0.3@port4 1");
    expect(generateNftablesRuleset(c, zones)).toContain(
      "ip daddr { 10.15.0.7, 10.15.0.16/28 } tcp dport 9000 counter ct mark set",
    );
    for (const bad of ["10.16.0.7", "10.15.0.17", "10.15.0.7; accept", "10.15.0.14/28"]) {
      c.addressLists[0].entries[0] = bad;
      expect(checkPlan(c).length).toBeGreaterThan(0);
    }
    c.addressLists = [];
    c.routes![0].alternate = "10.15.0.2";
    trunk.tags![1].pool!.start = "10.112.0.1";
    expect(checkPlan(c)).toHaveLength(3);
  });
  let dir: string;
  const run = vi.fn(async () => ({ stdout: "", stderr: "" }));
  const service = (simulation = true) =>
    new Gateway(
      {
        portsConfigPath: join(dir, "ports.json"),
        nftablesConfPath: join(dir, "gateway.nft"),
        networkdDir: join(dir, "networkd"),
      },
      zones,
      { run },
      { simulation, guestPath: "", timeoutMs: 120000 },
    );
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "gwtest-"));
    run.mockClear();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  });
  it.each([true, false])("keeps the trial topology across repeated interrupted recovery (legacy marker: %s)", async (legacy) => {
    const g = service();
    const result = await g.run({ action: "apply", actor: "admin", base: (await g.state()).base, plan: plan() });
    expect(result.status).toBe(200);
    const trial = (await g.state()).config;
    const file = join(dir, "ports.json.pending");
    const marker = async () => JSON.parse(await readFile(file, "utf8"));
    const pending = await marker();
    expect(pending.attempted).toEqual(trial);
    if (legacy) {
      delete pending.attempted;
      await writeFile(file, JSON.stringify(pending));
    } else {
      // A crash can occur before the new plan has made it into ports.json.
      await writeFile(join(dir, "ports.json"), JSON.stringify(pending.previous));
    }
    for (let i = 0; i < 2; i++) {
      const restarted = service(false);
      await restarted.recover(true);
      restarted.close();
      expect(await marker()).toMatchObject({ attempted: trial, restarting: true, deadline: 0 });
      expect(JSON.parse(await readFile(join(dir, "ports.json"), "utf8"))).toEqual(pending.previous);
    }
    await service().recover();
    const restored = await g.state();
    expect(restored.pending).toBeNull();
    expect(restored.history[0]).toMatchObject({ event: "Restored after restart", actor: "system", changes: [pending.id] });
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
  it.each(["revert", "restart"])("never goes back to a change that was undone: %s", async (how) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const g = service(), actor = "admin", good = plan();
    await g.run({ action: "apply", actor, base: (await g.state()).base, plan: good });
    const saved = await g.state();
    await g.run({ action: "confirm", actor, base: saved.base, changeId: saved.pending!.id });
    const bad = structuredClone(saved.config);
    bad.rules![1].port = 8080;
    await g.run({ action: "apply", actor, base: saved.base, plan: bad });
    const trial = await g.state();
    if (how === "revert") await g.run({ action: "revert", actor, base: trial.base, changeId: trial.pending!.id });
    else await service().startup();
    await writeFile(join(dir, "ports.json"), "");
    expect((await service().state()).config).toEqual(saved.config);
  });
  it("applies and reverts firewall policy without interrupting portal or networkd", async () => {
    const g = service();
    const actor = "admin";
    const initial = plan();
    await g.run({ action: "apply", actor, base: (await g.state()).base, plan: initial });
    const saved = await g.state();
    await g.run({ action: "confirm", actor, base: saved.base, changeId: saved.pending!.id });
    const next = structuredClone(saved.config);
    next.rules![1].port = 8080;
    next.addressLists = [{ name: "PMS", entries: ["10.15.0.7"] }];
    next.rules![0].destinationList = "PMS";
    run.mockClear();
    const change = () => g.run({ action: "apply", actor, base: saved.base, plan: next });
    expect((await change()).status).toBe(200);
    const trial = await g.state();
    expect(trial.config).toEqual(next);
    await service().run({ action: "revert", actor, base: trial.base, changeId: trial.pending!.id });
    expect((await g.state()).config).toEqual(saved.config);
    const nft = join(dir, "gateway.nft");
    const pair = [["nft", ["-c", "-f", nft + ".staged"]], ["nft", ["-f", nft]]];
    const loads = () => run.mock.calls.filter(([command]) => command !== "conntrack");
    expect(loads()).toEqual([...pair, ...pair]);
    // The connections of the policy that changed, once for the change and once for going back.
    expect(run.mock.calls.filter(([command]) => command === "conntrack")).toHaveLength(4);
    run.mockClear();
    run.mockResolvedValueOnce({ stdout: "", stderr: "" }).mockRejectedValueOnce(Error("commit failed"));
    expect((await change()).status).toBe(500);
    expect(loads()).toEqual([...pair, ...pair]);
    expect((await g.state()).config).toEqual(saved.config);
    expect((await g.state()).pending).toBeNull();
    next.routes![0].metric = 31;
    expect((await change()).status).toBe(200);
    expect(run).toHaveBeenCalledWith("networkctl", ["reload"]);
    // Guest DNS is served by the portal, so it needs the full install.
    const routed = await g.state();
    await g.run({ action: "confirm", actor, base: routed.base, changeId: routed.pending!.id });
    run.mockClear();
    const dns = { ...structuredClone(routed.config), guestDns: { servers: ["9.9.9.9"] } };
    expect((await g.run({ action: "apply", actor, base: routed.base, plan: dns })).status).toBe(200);
    expect(run).toHaveBeenCalledWith("networkctl", ["reload"]);
    expect((await g.state()).history.some((h) => h.changes.includes("Guest name servers: 9.9.9.9"))).toBe(true);
  });
  it("ends a temporary policy on time, with the connections it had opened", async () => {
    const g = service(), start = Date.now(), clock = vi.spyOn(Date, "now").mockReturnValue(start);
    try {
      const next = plan();
      next.rules![0].until = start + 3_600_000;
      expect((await g.run({ action: "apply", actor: "admin", base: (await g.state()).base, plan: next })).status).toBe(200);
      const opened = 'flush set inet hotelgw policy_0_on; add element inet hotelgw policy_0_on { "port5" timeout 2m }', timed = () => run.mock.calls.filter(([, args]) => String(args[0]).includes("policy_0_on") || args[0] === "-D");
      expect(timed()).toContainEqual(["nft", [opened]]);
      const saved = await g.state();
      await g.run({ action: "confirm", actor: "admin", base: saved.base, changeId: saved.pending!.id });
      const live = service(false);
      await live.monitor();
      run.mockClear();
      await live.monitor();
      expect(timed()).toEqual([]);
      clock.mockReturnValue(start + 40_000);
      await live.monitor();
      expect(timed()).toEqual([["nft", [opened]]]);
      run.mockClear();
      clock.mockReturnValue(start + 3_600_000);
      await live.monitor();
      expect(timed()).toEqual([["nft", ["flush set inet hotelgw policy_0_on"]], ["conntrack", ["-D", "-f", "ipv4", "--mark", expect.stringMatching(/^0x00[0-9a-f]{6}\/0x00ffffff$/)]]]);
    } finally { clock.mockRestore(); }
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
      'iifname "port5" oifname "port4" ip saddr 10.10.40.0/24 ip daddr 10.15.0.0/24 tcp dport 9000 counter ct mark set',
    );
    expect(nft).toContain('iifname "port6" ip protocol igmp');
    expect(nft.indexOf("udp dport 123 counter drop")).toBeLessThan(nft.indexOf("ip saddr 172.20.0.0/22 accept"));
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
    for (const part of ["overlaps", "Next hop", "DHCP", "Guests can't be connected"]) expect(errors).toContain(part);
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
  it("keeps every confirmed version, so staff can go back to any of them", async () => {
    const g = service(), first = await g.state();
    const change = async (port: number, keep = true) => {
      const s = await g.state(), next = plan();
      next.rules![0].port = port;
      await g.run({ action: "apply", actor: "tech", base: s.base, plan: next });
      const trial = await g.state();
      await g.run({ action: keep ? "confirm" : "revert", actor: "admin", base: trial.base, changeId: trial.pending!.id });
    };
    await change(9001); await change(9002, false); await change(9003);
    const list = await g.versions();
    // Newest first: two kept changes, and what the hotel had before them. The one that was undone isn't there.
    expect(list.map((v) => [v.actor, v.current])).toEqual([["admin", true], ["admin", false], [null, false]]);
    expect(list[0].changes.join(" ")).toContain("9003");
    expect(JSON.stringify(list)).not.toContain("interfaceName");
    expect((await g.version(list[1].id))!.rules![0].port).toBe(9001);
    expect((await g.version(list[2].id))!.ports).toEqual(first.config.ports);
    expect(await g.version("nothing")).toBeNull();
    // Going back is an ordinary change, with a review and two minutes to keep it.
    const back = await g.run({ action: "apply", actor: "tech", base: (await g.state()).base, plan: await g.version(list[1].id) });
    expect(back.status).toBe(200);
    expect((await g.state()).pending).not.toBeNull();
  });
});
