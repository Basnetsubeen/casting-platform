import { it, expect } from "vitest";
import { compile, routingReady, type Routing } from "../src/live-routing.js";
import { firstBootPlan } from "../src/gateway.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones } from "../src/types.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";

const plan = firstBootPlan(
  [1, 2, 3, 4, 5, 6].map((n) => "port" + n),
  zones,
);
Object.assign(plan.ports[3], { role: "LAN", subnet: "10.20.0.0/24", dhcp: false });
Object.assign(plan.ports[5], { role: "LAN", subnet: "10.21.0.0/24", dhcp: false });
const common = { link: "port4", peer: "10.20.0.2", imports: ["172.20.0.0/24"] };
const rip: Routing = { ...common, protocol: "rip" };
const profiles: Routing[] = [
  rip,
  { ...common, protocol: "bgp", local: 64512, remote: 64513, exports: ["port6"] },
  { ...common, protocol: "ospf", area: "0.0.0.0" },
  { ...common, protocol: "eigrp", local: 90 },
];
it.each(profiles)("enforces an exact kernel allowlist and one trusted peer on $protocol", (dynamic) => {
  const c = { ...plan, dynamic };
  expect(checkPlan(c)).toEqual([]);
  const files = compile(c);
  expect(files.zebra).toContain("ip protocol " + dynamic.protocol + " route-map ACCEPTED");
  expect(files.zebra).toContain("ip prefix-list PERMITTED deny 0.0.0.0/0 le 32");
  expect(generateNftablesRuleset(c, zones)).toContain('iifname "port4" ip saddr 10.20.0.2');
});
it("cannot select guest transit, a wrong next hop, protected routes, or raw commands", () => {
  for (const patch of [
    { link: "port2" },
    { peer: "10.20.0.1" },
    { peer: "10.21.0.2" },
    { command: "show" },
    { imports: [] },
    { imports: ["10.10.20.0/24"] },
    { imports: ["0.0.0.0/0"] },
    { imports: ["10.21.0.0/25"] },
    { imports: ["172.20.0.1/24"] },
    { forwardFrom: ["port2"] },
    { forwardFrom: ["port5"] },
  ])
    expect(checkPlan({ ...plan, dynamic: { ...rip, ...patch } }).length).toBeGreaterThan(0);
});
it("does not broaden existing policies without explicit opt-in", () => {
  const c = {
    ...plan,
    dynamic: rip,
    rules: [{ action: "accept" as const, from: "port6", to: "port4", protocol: "tcp" as const, port: 8443 }],
  };
  expect(generateNftablesRuleset(c, zones)).not.toContain("routed policy");
  expect(generateNftablesRuleset({ ...c, dynamic: { ...rip, forwardFrom: ["port6"] } }, zones)).toContain(
    'ip daddr 172.20.0.0/24 tcp dport 8443 counter accept comment "routed policy',
  );
});
it("requires a kernel route through the right peer and protocol", async () => {
  const route = { dev: "port4", gateway: common.peer, protocol: "rip" };
  for (const patch of [{}, { dev: "port2" }, { gateway: "10.20.0.3" }, { protocol: "static" }]) {
    const ok = await routingReady(rip, {
      run: async () => ({ stdout: JSON.stringify([{ ...route, ...patch }]), stderr: "" }),
    });
    expect(ok).toBe(!Object.keys(patch).length);
  }
});

const peers = [2, 3].map((n) => ({ endpoint: "10.20.0." + n, publicKey: Buffer.alloc(32, n).toString("base64") }));
it.each(profiles)("keeps $protocol on authenticated paths with exact source and egress checks", (p) => {
  const c = { ...plan, dynamic: { ...p, peers } };
  expect(checkPlan(c)).toEqual([]);
  const { config } = compile(c);
  const nft = generateNftablesRuleset(c, zones);
  expect(nft).toContain('iifname "port4" ip saddr 10.20.0.3 udp dport 53102 accept');
  expect(nft).toContain('iifname "aur-r2" ip saddr 10.254.250.6');
  expect(nft).toContain('ip daddr 172.20.0.0/24 oifname != { "aur-r1", "aur-r2" } drop');
  expect(config).not.toContain(peers[0].publicKey);
  expect(config).not.toContain(" network 10.20.0.0/");
  expect(config).toContain(
    p.protocol === "rip"
      ? " network aur-r2"
      : p.protocol === "bgp"
        ? "neighbor 10.254.250.6 weight 99"
        : " network 10.254.250.4/30",
  );
});
it("rejects duplicate identities, remote commands, invalid peers and overlapping overlay networks", () => {
  for (const override of [
    { endpoint: common.peer },
    { endpoint: "10.21.0.2" },
    { publicKey: peers[0].publicKey },
    { publicKey: Buffer.alloc(32).toString("base64") },
    { privateKey: "secret" },
    { remote: 65001 },
  ])
    expect(() =>
      compile({ ...plan, dynamic: { ...rip, peers: [peers[0], { ...peers[1], ...override }] } }),
    ).toThrow();
  expect(() => compile({ ...plan, dynamic: { ...rip, peers, imports: ["10.254.250.0/24"] } })).toThrow();
});
it("blocks confirmation on a stale or mismatched authenticated peer, including an idle backup", async () => {
  const route = { dev: "aur-r2", gateway: "10.254.250.6", protocol: "bgp" };
  const good = { state: "Established", pfxRcd: 1 };
  const now = Math.floor(Date.now() / 1000);
  for (const [stamp, key, session, expected] of [
    [now, peers[0].publicKey, good, true],
    [now - 200, peers[0].publicKey, good, false],
    [now, peers[1].publicKey, good, false],
    [now, peers[0].publicKey, { ...good, pfxRcd: 0 }, false],
  ] as const) {
    const ready = await routingReady(
      { ...profiles[1], peers },
      {
        run: async (cmd) => ({
          stderr: "",
          stdout:
            cmd === "ip"
              ? JSON.stringify([route])
              : cmd === "wg"
                ? "aur-r1 " + key + " " + stamp + "\naur-r2 " + peers[1].publicKey + " " + now
                : JSON.stringify({ peers: { "10.254.250.2": session, "10.254.250.6": good } }),
        }),
      },
    );
    expect(ready).toBe(expected);
  }
});

const ospf = { protocol: "ospf" as const, area: "0.0.0.0", slots: [2], imports: ["172.22.0.0/24", "172.23.0.0/24"] };
const multi: Routing = {
  ...common,
  protocol: "bgp",
  local: 64512,
  remote: 64513,
  exports: [],
  peers,
  slots: [1],
  fast: true,
  additional: [
    ospf,
    { protocol: "rip", slots: [2], imports: ["172.24.0.0/24"] },
    { protocol: "eigrp", local: 90, slots: [2], imports: ["172.25.0.0/24"] },
  ],
  redistribute: [{ from: "ospf", to: "bgp", prefixes: [ospf.imports[0]] }],
};
it("keeps four independent daemon filters and permits only exact approved exchanges", () => {
  const c = { ...plan, dynamic: multi };
  expect(checkPlan(c)).toEqual([]);
  const { files, zebra } = compile(c);
  expect(files.map((f) => f.protocol)).toEqual(["bgp", "ospf", "rip", "eigrp"]);
  expect(zebra.match(/^ip protocol .* route-map /gm)).toHaveLength(4);
  const [bgp, area, rip] = files;
  expect(bgp.config).toContain("redistribute ospf route-map PASS_OSPF");
  expect(bgp.config).toContain("ip prefix-list AURORA-OUT permit 172.22.0.0/24");
  expect(bgp.config).toContain("route-map PASS_OSPF deny 20");
  expect(bgp.config).not.toContain("172.23.");
  expect(bgp.config).not.toContain("neighbor 10.254.250.6");
  expect(bgp.config).toContain("timers 1 3");
  expect(area.config).toContain("ip ospf dead-interval 4");
  expect(rip.config).toContain("timers basic 5 20 15");
  const nft = generateNftablesRuleset(c, zones);
  expect(nft).toContain('iifname "aur-r2" ip saddr 10.254.250.6 ip protocol 89 accept');
  expect(nft).not.toContain('iifname "aur-r1" ip saddr 10.254.250.2 ip protocol 89 accept');
  expect(nft).toContain('ip daddr 172.22.0.0/24 oifname != { "aur-r2" } drop');
});
it.each(["ospf", "rip"] as const)("filters BGP exports into %s by route-map", (to) => {
  const files = compile({
    ...plan,
    dynamic: { ...multi, redistribute: [{ from: "bgp", to, prefixes: common.imports }] },
  }).files;
  const target = files.find((f) => f.protocol === to)!.config;
  expect(target).toContain("redistribute bgp route-map PASS_BGP");
  expect(target).toContain("ip prefix-list PASS_BGP permit 172.20.0.0/24");
  expect(target).toContain("ip prefix-list PASS_BGP deny 0.0.0.0/0 le 32");
});
it("rejects unauthenticated mixing, invalid slots, overlapping ownership, unfiltered targets and cycles", () => {
  const rule = multi.redistribute![0];
  for (const patch of [
    { peers: undefined },
    { slots: [1, 2] },
    { slots: [3] },
    { slots: [1, 1] },
    { additional: [ospf, ospf] },
    { additional: [{ ...ospf, imports: ["172.20.0.0/16"] }] },
    { additional: [{ ...ospf, imports: ["10.20.0.0/24"] }] },
    { redistribute: [rule, rule] },
    { redistribute: [rule, { from: "bgp", to: "ospf", prefixes: multi.imports }] },
    { redistribute: [{ ...rule, to: "eigrp" }] },
    { redistribute: [{ ...rule, from: "connected" }] },
    { redistribute: [{ ...rule, prefixes: ["172.22.0.0/25"] }] },
    { redistribute: [{ ...rule, prefixes: ["0.0.0.0/0"] }] },
  ]) {
    expect(checkPlan({ ...plan, dynamic: { ...multi, ...patch } as Routing }), JSON.stringify(patch)).not.toEqual([]);
  }
});

it("holds confirmation when any secondary protocol is stale, missing or learned from the wrong peer", async () => {
  const p: Routing = {
    ...multi,
    additional: [{ protocol: "rip", slots: [2], imports: ["172.24.0.0/24"] }],
    redistribute: [],
  };
  const stamp = Math.floor(Date.now() / 1000);
  for (const [seconds, device, present, expected] of [
    [19, "aur-r2", true, true],
    [20, "aur-r2", true, false],
    [2, "aur-r1", true, false],
    [2, "aur-r2", false, false],
  ] as const) {
    const ready = await routingReady(p, {
      run: async (cmd, args) => {
        let stdout = "";
        if (cmd === "wg")
          stdout = peers.map((peer, i) => "aur-r" + (i + 1) + " " + peer.publicKey + " " + stamp).join("\n");
        if (cmd === "ip")
          stdout = JSON.stringify(
            args.at(-1) === common.imports[0]
              ? [{ protocol: "bgp", dev: "aur-r1", gateway: "10.254.250.2" }]
              : present
                ? [{ protocol: "rip", dev: device, gateway: "10.254.250.6" }]
                : [],
          );
        if (cmd === "vtysh")
          stdout = args.includes("bgpd")
            ? JSON.stringify({ peers: { "10.254.250.2": { state: "Established", pfxRcd: 1 } } })
            : "10.254.250.6 0 0 120 00:00:" + String(seconds).padStart(2, "0");
        return { stdout, stderr: "" };
      },
    });
    expect(ready).toBe(expected);
  }
});
it("does not leak routing permissions between protocol-specific peer slots", () => {
  const c = {
    ...plan,
    dynamic: { ...multi, forwardFrom: ["port6"] },
    rules: [{ action: "accept" as const, from: "port6", to: "port4", protocol: "tcp" as const, port: 443 }],
  };
  const lines = generateNftablesRuleset(c, zones)
    .split("\n")
    .filter((line) => line.includes("routed policy"));
  expect(lines).toHaveLength(5);
  for (const line of lines) {
    expect(line).toContain(line.includes("172.20.") ? 'oifname "aur-r1"' : 'oifname "aur-r2"');
    expect(line).toContain("tcp dport 443");
  }
});
