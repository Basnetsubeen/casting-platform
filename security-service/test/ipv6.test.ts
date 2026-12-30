import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { belongs, half, isPublic, plain } from "../src/address.js";
import { appRules } from "../src/apps.js";
import { Countries } from "../src/countries.js";
import { engineConfig } from "../src/engine-config.js";
import { Inspector } from "../src/inspector.js";
import { parseList } from "../src/lists.js";
import type { Network, PortEntry } from "../src/networks.js";
import { nftRuleset } from "../src/nft.js";
import { policySchema } from "../src/policy.js";

const GUESTS: Network = { id: "port2", role: "HOTSPOT", subnet: "10.10.20.0/24", six: ["2001:db8:40:1::/64"] }, OFFICE: Network = { id: "port5", role: "CORPORATE", subnet: "10.10.40.0/24", six: ["2001:db8:40:7::/64"] };
const policy = (p: object = {}) => policySchema.parse(p);
const rules = (over: object = {}) => nftRuleset({ networks: [GUESTS, OFFICE], wans: ["port1"], queues: 1, policy: policy(), isolated: [], ...over });

test("addresses are read however they are written", () => {
  expect([half("2001:db8:40:7::1"), half("2001:0db8:0040:0007:0000:0000:0000:0001"), half("::1")]).toEqual(["2001:db8:40:7", "2001:db8:40:7", "0:0:0:0"]);
  expect([plain("2001:0DB8:0040:0007:0000:0000:0000:0001"), plain("10.0.0.1")]).toEqual(["2001:db8:40:7::1", "10.0.0.1"]);
  expect([belongs("2001:db8:40:7::9", OFFICE), belongs("2001:db8:40:1::9", OFFICE), belongs("10.10.40.9", OFFICE), belongs("nonsense", OFFICE)]).toEqual([true, false, true, false]);
  // Only IPv4 visitors can reach the hotel, so only they are ever banned.
  expect(isPublic("2001:db8::1")).toBe(false);
});

describe("what the engine and the firewall do with it", () => {
  test("a network's own rules count for both kinds of address", () => {
    expect(engineConfig([GUESTS, OFFICE], policy())).toContain('HOME_NET: "[10.10.20.0/24,2001:db8:40:1::/64,10.10.40.0/24,2001:db8:40:7::/64]"');
    expect(appRules(policy({ networks: { port2: { mode: "block", apps: ["netflix"], sites: [] } } }), [GUESTS, OFFICE])).toContain("drop tls [10.10.20.0/24,2001:db8:40:1::/64] any -> any any");
  });
  test("countries and lists block both", () => {
    const text = rules({ blocked: ["203.0.113.0/24", "2001:db8:f::/48"], listed: { block: ["198.51.100.7", "2001:db8:bad::/48"], watch: [] } });
    expect(text).toContain("type ipv4_addr; flags interval; auto-merge;\n    elements = { 203.0.113.0/24 }");
    expect(text).toContain("type ipv6_addr; flags interval; auto-merge;\n    elements = { 2001:db8:f::/48 }");
    expect(text).toContain('iifname { "port2", "port5" } ip6 daddr @countries_six counter name country_out drop');
    expect(text).toContain('iifname { "port2", "port5" } ip6 daddr @listed_block_six update @listed_six { iifname . ether saddr . ip6 daddr . th dport } drop');
    expect(rules({ blocked: ["203.0.113.0/24"], listed: { block: ["198.51.100.7"], watch: [] } })).not.toMatch(/ip6 daddr/);
  });
  test("a flood counts both together", () => {
    const text = rules({ policy: policy({ flood: { mode: "block", device: 200, visitor: 50 } }) });
    expect(text).toMatch(/meta nfproto ipv6 ct state new update @device_rate { ether saddr limit rate over 200\/second burst 400 packets } update @flood_six { iifname \. ether saddr } drop/);
    expect(text).toMatch(/meta nfproto ipv4 ct state new update @device_rate/);
  });
  test("a device that announces itself as a router is noticed, a smart speaker isn't", () => {
    // Speakers and hubs announce a way to their own small network and say they are no router: lifetime zero.
    expect(rules({ policy: policy({ threats: "watch" }) })).toContain('iifname { "port2", "port5" } icmpv6 type nd-router-advert @th,48,16 != 0 update @routers { iifname . ether saddr } drop');
    expect(rules()).not.toContain("@routers");
  });
  test("opened networks can't slip past the opening over IPv6", () => {
    const text = rules({ networks: [GUESTS, { ...OFFICE, inner: "127.65.0.0/16" }], policy: policy({ threats: "block", tls: { networks: ["port5"] } }) });
    expect(text).toContain('iifname { "port5" } oifname { "port1" } meta nfproto ipv6 tcp dport { 443, 465, 993, 995, 8443 } reject with tcp reset');
  });
});

test("lists may hold IPv6 addresses, but never the whole internet or a private range", () => {
  expect(parseList("2001:db8:BAD::/48 ; spam\n2a00:1450:4001:0::5/128\n2000::/3\nfd00::/8\nfe80::1\n::1\n2001:db8::/200").addresses).toEqual(["2001:db8:bad::/48", "2a00:1450:4001::5"]);
});

describe("countries", () => {
  const lines = ["ripencc|XA|ipv4|203.0.113.0|256|20200101|allocated|x", "ripencc|XA|ipv6|2001:db8:a::|48|20200101|allocated|x", "apnic|XB|ipv6|2001:db8:b::|48|20200101|assigned|x", "apnic|XB|ipv6|2001:db8:c::|48|20200101|reserved|x"];
  const make = (dir: string) => new Countries(path.join(dir, "countries.json"), () => 1_800_000_000_000, async () => (async function* () { yield* lines; })(), 1);
  test("know where an IPv6 address is registered", async () => {
    const c = make(mkdtempSync(path.join(tmpdir(), "sec-"))); await c.refresh();
    expect(c.blocks(["XA"])).toEqual(["203.0.113.0-203.0.113.255", "2001:db8:a::/48"]);
    expect([c.of("2001:db8:a:9::1"), c.of("2001:db8:b::1"), c.of("2001:db8:c::1"), c.of("203.0.113.9")]).toEqual(["XA", "XB", "", "XA"]);
  });
  test("a list saved before IPv6 is used, and fetched again", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sec-")); writeFileSync(path.join(dir, "countries.json"), JSON.stringify({ at: 1_800_000_000_000, ranges: { XA: [[3405803776, 3405804031]] } }));
    const c = make(dir); await c.start();
    expect([c.blocks(["XA"]), c.due]).toEqual([["203.0.113.0-203.0.113.255"], true]);
    await c.refresh(); expect(c.due).toBe(false);
  });
});

describe("one device, two kinds of address", () => {
  const MAC = "02:00:00:00:00:09", SIX = "2001:db8:40:7::9", LONG = "2001:0db8:0040:0007:0000:0000:0000:0009";
  let live: Record<string, string[]>, near: object[], flows: string, sets: Record<string, string>, calls: string[], dir: string, now: number, inspector: Inspector;
  const ports: PortEntry[] = [{ role: "WAN", interfaceName: "port1" }, { role: "CORPORATE", interfaceName: "port5", subnet: "10.10.40.0/24" }];
  const seen = (name: string, ...rows: unknown[][]) => JSON.stringify({ nftables: [{ set: { name, elem: rows.map((concat) => ({ elem: { val: { concat } } })) } }] });
  const alert = (over: object = {}) => inspector.onEvent(JSON.stringify({ event_type: "alert", src_ip: LONG, src_port: 5000, dest_ip: "2001:0db8:000f:0000:0000:0000:0000:0001", dest_port: 443, proto: "TCP",
    alert: { action: "blocked", signature_id: 2_000_001, signature: "ET MALWARE T", category: "Trojan", metadata: { signature_severity: ["Major"], confidence: ["High"] } }, ...over }));
  beforeEach(async () => {
    live = { port5: ["2001:db8:40:7::/64"] }; flows = ""; sets = {}; calls = []; now = 1_800_000_000_000; dir = mkdtempSync(path.join(tmpdir(), "sec-"));
    near = [{ dst: "fe80::9", lladdr: MAC }, { dst: SIX, lladdr: MAC }, { dst: "10.10.40.9", lladdr: MAC }];
    inspector = new Inspector({ run: async (cmd, args) => {
      calls.push([cmd, ...args].join(" "));
      const out = cmd === "ip" && args.includes("neigh") ? JSON.stringify(near) : cmd === "conntrack" ? flows : args.includes("list") ? sets[args.at(-1)!] ?? "" : "";
      return { code: 0, stdout: Buffer.from(out), stderr: "", timedOut: false, missing: false };
    } }, async () => ports, { stateDir: dir, now: () => now, download: async () => Buffer.from(""), cpus: 4, six: () => live, list: async () => "2001:db8:f::66" });
    await inspector.start(); await inspector.setPolicy({ threats: "block", autoIsolate: true, traffic: true }); await inspector.idle();
  });
  const config = () => readFileSync(path.join(dir, "engine/suricata.yaml"), "utf8");

  test("an attack over IPv6 is reported on the device and cuts it off", async () => {
    await alert();
    expect(inspector.events().threats[0]).toMatchObject({ network: "port5", outgoing: true, device: { ip: "10.10.40.9", mac: MAC }, remote: "2001:db8:f::1" });
    expect(inspector.status().isolated).toMatchObject([{ mac: MAC, ip: "10.10.40.9" }]);
  });
  test("a device with only IPv6 is still found", async () => {
    near = [{ dst: SIX, lladdr: MAC }];
    await alert();
    expect(inspector.events().threats[0].device).toEqual({ ip: SIX, mac: MAC });
  });
  test("a visitor's IPv6 address is never banned, since none can come in", async () => {
    await inspector.setPolicy({ threats: "block", visitors: "block" }); await inspector.idle();
    await alert({ src_ip: "2001:db8:f::1", dest_ip: LONG, direction: "to_server" });
    expect(inspector.status().banned).toEqual([]);
  });
  test("traffic is counted once for each device", async () => {
    const line = (family: string, src: string, dst: string, mb: number) => `${family}     10 tcp      6 100 ESTABLISHED src=${src} dst=${dst} sport=5000 dport=443 packets=1 bytes=10 src=${dst} dst=${src} sport=443 dport=5000 packets=1 bytes=${mb * 1048576} [ASSURED] mark=0 use=1`;
    await inspector.measure(); now += 30_000;
    flows = [line("ipv6", SIX, "2001:db8:f::1", 3), line("ipv4", "10.10.40.9", "203.0.113.9", 2)].join("\n"); await inspector.measure();
    const { networks, devices } = inspector.traffic();
    expect(networks).toMatchObject([{ id: "port5", devices: 1, connections: 2 }]);
    expect(devices).toMatchObject([{ ip: "10.10.40.9", connections: 2 }]);
  });
  test("a new block from the provider reaches the engine, and a line that is down changes nothing", async () => {
    expect(config()).toContain("2001:db8:40:7::/64");
    live = {}; calls = []; await inspector.tick();
    expect(config()).toContain("2001:db8:40:7::/64");
    expect(calls.some((c) => c.startsWith("systemctl restart"))).toBe(false);
    live = { port5: ["2001:db8:99:7::/64"] }; await inspector.tick();
    expect(config()).toContain("2001:db8:99:7::/64");
    expect(config()).not.toContain("2001:db8:40:7::/64");
  });
  test("what the firewall stopped over IPv6 is listed with the device", async () => {
    await inspector.setPolicy({ threats: "watch", lists: [{ id: "bad", name: "Bad", url: "https://lists.example.com/x", action: "block" }], flood: { mode: "block" } }); await inspector.idle();
    sets = { listed_six: seen("listed_six", ["port5", MAC, "2001:db8:f::66", 443]), flood_six: seen("flood_six", ["port5", MAC]), routers: seen("routers", ["port5", MAC]) };
    await inspector.tick();
    expect(inspector.events().threats.map((t) => [t.title, t.device.ip, t.remote]).sort()).toEqual([
      ["Announced itself as an IPv6 router", "10.10.40.9", "10.10.40.1"], ["Contacted an address on “Bad”", "10.10.40.9", "2001:db8:f::66"], ["Opened too many connections at once", "10.10.40.9", "Many addresses"]]);
  });
});
