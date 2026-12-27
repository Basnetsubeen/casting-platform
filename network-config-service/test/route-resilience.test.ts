import { it, expect, vi } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { buildApp } from "../src/app.js";
import { savePortsConfig } from "../src/store.js";
import { simulatePolicy } from "../src/route-simulation.js";
import { RouteChanges } from "../src/route-watch.js";
import { firstBootPlan } from "../src/gateway.js";
import { inspectRouting, compile, type Routing } from "../src/live-routing.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { DEFAULT_ZONE_CONFIG as zones } from "../src/types.js";
const base = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
Object.assign(base.ports[3], { role: "LAN", subnet: "10.20.0.0/24", dhcp: false });
const peers = [2, 3, 4].map((n) => ({ endpoint: "10.20.0." + n, publicKey: Buffer.alloc(32, n).toString("base64") }));
const bgp = {
  protocol: "bgp" as const,
  link: "port4",
  local: 64512,
  remote: 64513,
  peer: peers[0].endpoint,
  exports: [],
  imports: ["172.20.0.0/24"],
};
const profile: Routing = {
  ...bgp,
  bfd: true,
  peers,
  slots: [1, 2],
  additional: [{ protocol: "ospf", area: "0.0.0.0", slots: [3], imports: ["172.22.0.0/24", "172.23.0.0/24"] }],
  redistribute: [{ from: "ospf", to: "bgp", prefixes: ["172.22.0.0/24"] }],
};
it("uses a separate adaptive profile per tunnel and scopes echo to the authenticated peer", () => {
  const dynamic = { ...profile, bfdIntervalMs: 100 as const, bfdAdaptive: true };
  const plan = { ...base, dynamic };
  const { config } = compile(plan);
  expect(config).toContain("neighbor 10.254.250.6 bfd profile AURORA-aur-r2");
  expect(config).toContain("ip ospf bfd profile AURORA-aur-r3");
  expect(config.match(/^ profile AURORA-aur-r/gm)).toHaveLength(3);
  expect(generateNftablesRuleset(plan, zones)).toContain(
    'iifname "aur-r3" ip saddr 10.254.250.10 ip daddr 10.254.250.9 icmp type echo-request limit rate',
  );
  expect(() => compile({ ...base, dynamic: { ...dynamic, bfdIntervalMs: 200 } })).toThrow();
  expect(() => compile({ ...base, dynamic: { ...dynamic, bfd: false } })).toThrow();
});
it("limits BFD to authenticated BGP and OSPF paths", () => {
  const { config } = compile({ ...base, dynamic: profile });
  expect(config).toContain("neighbor 10.254.250.6 bfd profile AURORA");
  expect(config).toContain("ip ospf bfd");
  expect(config).toContain("transmit-interval 200");
  const rapid = compile({ ...base, dynamic: { ...profile, bfdIntervalMs: 100 } }).config;
  expect(rapid).toContain("transmit-interval 100");
  expect(rapid).toContain("receive-interval 100");
  expect(rapid).toContain("detect-multiplier 3");
  expect(() => compile({ ...base, dynamic: { ...profile, bfd: false, bfdIntervalMs: 100 } })).toThrow();
  expect(config).not.toContain("neighbor 10.254.250.10 bfd");
  const nft = generateNftablesRuleset(
    {
      ...base,
      dynamic: {
        ...profile,
        additional: [{ protocol: "rip", slots: [3], imports: ["172.24.0.0/24"] }],
        redistribute: [],
      },
    },
    zones,
  );
  expect(nft.match(/udp dport 3784 accept/g)).toHaveLength(2);
  expect(nft).toContain(
    'iifname "aur-r1" ip saddr 10.254.250.2 ip daddr 10.254.250.1 ip ttl 255 udp dport 3784 accept',
  );
  expect(nft.indexOf("3784, 3785, 4784")).toBeLessThan(nft.indexOf("ct state established,related accept"));
  expect(() => compile({ ...base, dynamic: { ...bgp, bfd: true } })).toThrow();
  expect(() =>
    compile({
      ...base,
      dynamic: { protocol: "rip", link: bgp.link, peer: bgp.peer, imports: bgp.imports, peers, bfd: true },
    }),
  ).toThrow();
  expect(compile({ ...base, dynamic: bgp }).config).not.toContain("bfd");
});
it("refuses confirmation with missing, mismatched, down or unreadable BFD state", async () => {
  const up = { interface: "aur-r1", peer: "10.254.250.2", status: "up", multihop: false };
  const rapid = {
    ...up,
    "receive-interval": 100,
    "transmit-interval": 100,
    "detect-multiplier": 3,
    "remote-receive-interval": 100,
    "remote-transmit-interval": 100,
    "remote-detect-multiplier": 3,
  };
  for (const [response, expected, interval, detect, mismatch] of [
    [JSON.stringify([rapid]), true, 100, 300],
    [JSON.stringify([{ ...rapid, "remote-transmit-interval": 200 }]), false, 100, 600, true],
    [JSON.stringify([{ ...rapid, "remote-detect-multiplier": 5 }]), false, 100, 500, true],
    [JSON.stringify([{ ...rapid, "remote-receive-interval": 200 }]), false, 100, 300, true],
    [JSON.stringify([up]), false, 100, undefined, true],
    [JSON.stringify([up, up]), false],
    [JSON.stringify([up]), true],
    ["[]", false],
    ["bad json", false],
    [JSON.stringify([{ ...up, interface: "other" }]), false],
    [JSON.stringify([{ ...up, status: "down" }]), false],
    [JSON.stringify([{ ...up, multihop: true }]), false],
  ] as const) {
    const result = await inspectRouting(
      { ...bgp, bfd: true, bfdIntervalMs: interval, peers: [peers[0]] },
      {
        run: async (cmd, args) => ({
          stderr: "",
          stdout:
            cmd === "wg"
              ? "aur-r1 " + peers[0].publicKey + " " + Math.floor(Date.now() / 1000)
              : cmd === "ip"
                ? JSON.stringify([{ dev: "aur-r1", gateway: up.peer, protocol: "bgp" }])
                : args.includes("bfdd")
                  ? response
                  : JSON.stringify({ peers: { [up.peer]: { state: "Established", pfxRcd: 1 } } }),
        }),
      },
    );
    expect(result.ready).toBe(expected);
    expect(result.peers?.[0].bfdDetectMs).toBe(detect);
    expect(result.peers?.[0].bfdMismatch).toBe(mismatch);
  }
});
it("models primary loss, total loss and exact redistribution without changing the plan", () => {
  const saved = JSON.stringify({ base, profile });
  const probe = (protocol: string, prefix: string, failed: number[]) =>
    simulatePolicy(base, profile, { protocol, prefix, failed }).simulation!;
  const loss = probe("bgp", bgp.imports[0], [1]);
  expect(loss.normal.preferred).toBe(1);
  expect(loss.scenario.preferred).toBe(2);
  expect(probe("bgp", "172.20.0.0/25", []).scenario.paths).toEqual([]);
  expect(probe("bgp", "0.0.0.0/0", []).scenario.paths).toEqual([]);
  expect(probe("ospf", "172.22.0.0/24", [1]).scenario.destinations[0].peers).toEqual([2]);
  expect(probe("ospf", "172.23.0.0/24", []).scenario.destinations[0].peers).toEqual([]);
  expect(probe("ospf", "172.22.0.0/24", [3]).scenario.destinations[0].peers).toEqual([]);
  expect(probe("bgp", bgp.imports[0], [1, 2, 3]).scenario.unreachable).toHaveLength(3);
  expect(JSON.stringify({ base, profile })).toEqual(saved);
});
it("rejects malformed scenarios and unsafe profiles before simulation", () => {
  const input = { protocol: "bgp", prefix: bgp.imports[0], failed: [] };
  for (const patch of [
    { failed: [1, 1] },
    { failed: [4] },
    { protocol: "rip" },
    { prefix: "172.20.0.3/24" },
    { command: "run" },
  ])
    expect(simulatePolicy(base, profile, { ...input, ...patch }).error).toBeTruthy();
  expect(simulatePolicy(base, { ...profile, slots: [1, 2, 3] }, input).error).toBeTruthy();
});
const primary = "172.20.0.0/24 via 10.254.250.2 dev aur-r1 proto bgp metric 20";
const alt = primary.replace("250.2", "250.6").replace("aur-r1", "aur-r2");
it("deduplicates route refreshes and delete/add pairs, ignores unrelated routes and clears after stability", () => {
  const w = new RouteChanges(profile);
  w.observe(primary, 1);
  for (const line of [
    primary,
    "Deleted " + primary,
    "Deleted " + primary,
    alt,
    alt,
    primary,
    alt + " table 112",
    alt.replace("bgp", "ospf"),
    alt.replace("172.20.", "172.99."),
  ])
    w.observe(line, 10);
  expect(w.alerts(11)).toEqual([]);
  w.observe(alt.replace("bgp", "186"), 12);
  expect(w.alerts(13)).toMatchObject([{ changes: 3, prefix: bgp.imports[0], withdrawn: false }]);
  expect(w.alerts(120012)).toEqual([]);
});
it("caps history during a storm and holds an alert while the route remains withdrawn", () => {
  const w = new RouteChanges(profile);
  for (let i = 0; i < 5000; i++) w.observe(i % 2 ? primary : alt, i);
  w.observe("Deleted " + primary, 5001);
  expect(w.alerts(5002)[0]).toMatchObject({ changes: 64, withdrawn: true });
  expect(w.alerts(150000)[0].withdrawn).toBe(true);
  w.observe(primary, 150001);
  expect(w.alerts(270001)).toHaveLength(0);
});

it("seeds the current path and excludes monitoring gaps from recovery", () => {
  const w = new RouteChanges(profile);
  w.baseline(primary, 10);
  w.observe(alt, 11);
  w.observe(primary, 12);
  w.observe(alt, 13);
  expect(w.alerts(14)[0].changes).toBe(3);
  w.baseline("", 12);
  expect(w.alerts(120012)[0].withdrawn).toBe(false);
  w.baseline(alt, 120013);
  expect(w.alerts(120014)).toHaveLength(1);
  expect(w.alerts(240013)).toHaveLength(0);
});

it("simulates through the service API without writing settings or invoking network commands", async () => {
  const dir = await mkdtemp(tmpdir() + "/route-test-");
  const paths = { networkdDir: dir, nftablesConfPath: dir + "/nft.conf", portsConfigPath: dir + "/ports.json" };
  const run = vi.fn();
  const app = buildApp({ paths, gateway: { simulation: true, guestPath: dir + "/guest.json" }, runner: { run } });
  try {
    await savePortsConfig(base, paths.portsConfigPath);
    const before = await readFile(paths.portsConfigPath, "utf8");
    const request = (failed: number[]) =>
      app.inject({
        method: "POST",
        url: "/routing-preview",
        payload: { profile, scenario: { protocol: "bgp", prefix: bgp.imports[0], failed } },
      });
    const r = await request([1]);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().simulation.scenario.preferred).toBe(2);
    expect((await request([4])).statusCode).toBe(400);
    expect(await readFile(paths.portsConfigPath, "utf8")).toBe(before);
    expect(run).not.toHaveBeenCalled();
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
