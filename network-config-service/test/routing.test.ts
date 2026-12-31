import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeChanges } from "../src/describe.js";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { swanctl } from "../src/ipsec.js";
import { checkPlan } from "../src/plan.js";
import { frr, parseRouting, ROUTING_SECRET, saveRoutingKey, writeRouting } from "../src/routing.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

const A = "a".repeat(32), B = "b".repeat(32), keys = { [A]: "Ospf.Key-1234567", [B]: "Bgp.Key-12345678" };
type Routing = NonNullable<PortsConfig["routing"]>;
const peer = { name: "Provider", network: "port1", address: "198.51.100.1", as: 65001, key: B };
const plan = (more: Partial<Routing> = {}): PortsConfig => {
  const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5"], zones);
  c.ports[0].staticWan = { address: "198.51.100.2/28", gateway: "198.51.100.1", dns: ["9.9.9.9"] };
  return { ...c, routing: { share: ["port5"], accept: ["172.20.0.0/16"], ospf: { networks: ["port5"], area: 0, key: A }, bgp: { as: 65010, peers: [peer] }, ...more } };
};
const problems = (more: Partial<Routing>) => checkPlan(plan(more)).join(" | ");

describe("swapping routes with other routers", () => {
  it("accepts what works and refuses what can’t, the guest network above all", () => {
    expect(checkPlan(plan())).toEqual([]);
    expect(problems({ ospf: undefined, bgp: undefined })).toContain("OSPF or BGP");
    expect(problems({ share: ["port2"] })).toContain("guest network is never shared");
    expect(problems({ ospf: { networks: ["port2"], area: 0, key: A } })).toContain("guest network is never shared");
    expect(problems({ share: ["vlan999"] })).toContain("networks that exist");
    expect(problems({ accept: ["172.20.0.1/16"] })).toContain("is not a network");
    expect(problems({ accept: ["0.0.0.0/1"] })).toContain("is not a network");
    for (const [bad, why] of [[{ address: "198.51.100.2" }, "another one"], [{ address: "203.0.113.1" }, "another one"], [{ network: "port2", address: "10.10.20.9" }, "internet line with a fixed"], [{ as: 0 }, "AS number"], [{ name: "a\nrouter bgp 1" }, "letters"]] as const)
      expect(problems({ bgp: { as: 65010, peers: [{ ...peer, ...bad }] } })).toContain(why);
    expect(problems({ bgp: { as: 65010, peers: [peer, { ...peer, name: "Twice" }] } })).toContain("Duplicate");
  });
  it("opens the firewall to the neighbours only", () => {
    const rules = generateNftablesRuleset(plan(), zones);
    expect(rules).toContain('iifname "port5" ip saddr 10.10.40.0/24 ip protocol 89 accept');
    expect(rules).toContain('iifname "port1" ip saddr 198.51.100.1 tcp dport 179 accept');
    expect(generateNftablesRuleset({ ...plan(), routing: undefined }, zones)).not.toMatch(/dport 179|protocol 89/);
  });
  it("refuses pieces of the hotel’s own networks before it believes anything", () => {
    const c = plan({ accept: ["10.0.0.0/8"] });
    c.tunnels = [{ id: 1, name: "Office", remote: "203.0.113.9", key: A, networks: ["10.99.0.0/16"], access: ["port5"] }];
    const lines = frr(c, keys)!.split("\n"), at = (l: string) => { const i = lines.findIndex((v) => v.endsWith(l)); expect(i, l).toBeGreaterThan(-1); return i; };
    for (const n of ["10.10.20.0/24", "10.10.40.0/24", "10.99.0.0/16", "10.254.254.0/24", "172.17.0.0/16"]) expect(at(`deny ${n} le 32`)).toBeLessThan(at("permit 10.0.0.0/8 le 32"));
    expect(lines).toContain("ip protocol ospf route-map HEARD");
    expect(lines.filter((l) => l.startsWith("ip prefix-list TOLD"))).toEqual(["ip prefix-list TOLD seq 1 permit 10.10.40.0/24", "ip prefix-list TOLD seq 9999 deny any"]);
  });
  describe("in an area that takes no outside routes", () => {
    const area = (kind?: "stub" | "nssa", area = 5) => plan({ share: ["port5", "vlan30"], ospf: { networks: ["port5"], area, key: A, ...(kind && { kind }) } });
    it("can't be area 0, which joins the others", () => {
      expect(checkPlan(area("stub"))).toEqual([]);
      expect(checkPlan(area("nssa"))).toEqual([]);
      for (const kind of ["stub", "nssa"] as const) expect(checkPlan(area(kind, 0)).join()).toContain("Area 0");
      expect(checkPlan(area("total" as "stub"))).not.toEqual([]);
    });
    it("names the shared networks as its own in a stub area, because nothing else is passed on there", () => {
      const conf = frr(area("stub"), keys)!, block = (n: string) => conf.match(new RegExp(`^interface ${n}\\n[^]*?^exit$`, "m"))?.[0] ?? "";
      expect(conf).toContain(" area 5 stub\n");
      expect(conf).not.toContain("redistribute");
      expect(block("vlan30")).toBe("interface vlan30\n ip ospf area 5\nexit");
      expect(block("port5")).toContain("no ip ospf passive");
      expect(conf.match(/^interface port5$/gm)).toHaveLength(1);
      expect(conf).toContain(" passive-interface default");
    });
    it("may pass on its own networks in a not-so-stubby one, and changes nothing elsewhere", () => {
      expect(frr(area("nssa"), keys)).toMatch(/ area 5 nssa\n redistribute connected metric-type 1 route-map TOLD/);
      expect(frr(area(), keys)).not.toMatch(/ area 5 /);
    });
    it("is named in the list of changes", () => {
      expect(describeChanges(area(), area("stub")).join()).toContain("OSPF: stub area 5");
    });
  });
  describe("over an IPsec link", () => {
    const far = { name: "Cloud", network: "ipsec1", address: "169.254.10.1", as: 64512, key: B };
    const over = (link: object = {}, more: Partial<Routing> = {}) => ({ ...plan({ ospf: undefined, bgp: { as: 65010, peers: [far] }, ...more }), tunnels: [{ id: 1, name: "Cloud", remote: "203.0.113.9", key: A, inside: "169.254.10.2/30", networks: [], access: ["port5"], ...link }] }) as PortsConfig;
    it("needs an address on the link, and a router there when no networks are typed", () => {
      expect(checkPlan(over())).toEqual([]);
      expect(checkPlan(over({}, { bgp: undefined, ospf: { networks: ["ipsec1"], area: 0, key: A } }))).toEqual([]);
      expect(checkPlan(over({ inside: undefined })).join()).toMatch(/at least one of their networks.+address on the link/);
      expect(checkPlan({ ...over(), routing: undefined }).join()).toContain("at least one of their networks");
      for (const inside of ["169.254.10.0/30", "169.254.10.3/30", "10.10.40.9/30", "169.254.0.2/16", "169.254.213.2/30", "x"]) expect(checkPlan(over({ inside })), inside).not.toEqual([]);
      expect(checkPlan(over({}, { bgp: { as: 65010, peers: [{ ...far, address: "169.254.10.2" }] } })).join()).toContain("another one");
      expect(checkPlan(over({}, { share: ["ipsec1"] }))).not.toEqual([]);
    });
    it("lets the link carry whatever the routes say", () => {
      expect(swanctl(over(), { [A]: "x".repeat(20) })).toMatch(/local_ts = 0\.0\.0\.0\/0\s+remote_ts = 0\.0\.0\.0\/0/);
      const file = generateNetworkdFiles(over({ networks: ["172.30.0.0/16"] }), zones).find((f) => f.filename === "35-ipsec1.network")!.content;
      expect(file).toContain("Address=169.254.10.2/30");
      expect(file).toContain("Destination=172.30.0.0/16");
      const conf = frr(over({}, { ospf: { networks: ["ipsec1"], area: 0, key: A } }), keys)!;
      expect(conf).toContain("deny 169.254.10.0/30 le 32");
      expect(conf).toContain("router-id 169.254.10.2");
      expect(conf).toMatch(/interface ipsec1\n(.*\n)* ip ospf network point-to-point/);
    });
    it("opens the ticked networks to what may be heard there, and to nothing that pretends to be the hotel", () => {
      const rules = generateNftablesRuleset(over({ networks: ["172.20.9.0/24", "172.30.0.0/16"] }), zones);
      expect(rules).toContain('iifname "ipsec1" ip saddr 169.254.10.1 tcp dport 179 accept');
      expect(rules).toContain('iifname "ipsec1" oifname "port5" ip saddr { 172.30.0.0/16, 172.20.0.0/16 } ip daddr 10.10.40.0/24 accept;');
      expect(rules.indexOf('iifname "ipsec*" ip saddr { 10.10.')).toBeGreaterThan(-1);
      expect(rules.indexOf('iifname "ipsec*" ip saddr { 10.10.')).toBeLessThan(rules.indexOf('iifname "ipsec1" oifname "port5"'));
      // A link without a router stays with its own networks.
      expect(generateNftablesRuleset({ ...over({ networks: ["172.30.0.0/16"] }), routing: plan().routing }, zones)).toContain('oifname "port5" ip saddr { 172.30.0.0/16 }');
      const c = over(); c.rules = [{ name: "Reports", from: "ipsec1", to: "port5", protocol: "tcp", port: 443, action: "accept" }];
      expect(checkPlan(c)).toEqual([]);
      expect(generateNftablesRuleset(c, zones)).toMatch(/iifname "ipsec1".+172\.20\.0\.0\/16.+443/);
    });
  });
  it("keeps the settings to itself, and writes them only when they change", async () => {
    const dir = await mkdtemp(join(tmpdir(), "routing-")), conf = join(dir, "frr.conf"), file = join(dir, "keys.json");
    const one = await saveRoutingKey(undefined, file), two = await saveRoutingKey("Typed.Key-1", file);
    expect(one.secret).toMatch(ROUTING_SECRET);
    expect(two).toEqual({ key: expect.stringMatching(/^[a-f0-9]{32}$/) });
    const c = plan({ ospf: { networks: ["port5"], area: 0, key: one.key }, bgp: undefined });
    expect([await writeRouting(c, conf, file), await writeRouting(c, conf, file)]).toEqual([true, false]);
    expect((await stat(conf)).mode & 0o777).toBe(0o600);
    expect(await readFile(conf, "utf8")).toContain("md5 " + one.secret);
    expect(await writeRouting({ ...c, routing: undefined }, conf, file)).toBe(true);
    await expect(stat(conf)).rejects.toThrow();
    expect(() => frr(plan(), {})).toThrow("key");
    for (const bad of ["short", "has space 1", "a".repeat(17), "with\nline12", "hash#hash1", "pipe|pipe1"]) expect(ROUTING_SECRET.test(bad)).toBe(false);
  });
  it("says in words what changes, and never shows a key", () => {
    const said = describeChanges(plan({ bgp: undefined }), plan({ accept: ["172.20.0.0/16", "172.21.0.0/16"], ospf: { networks: ["port5"], area: 0, key: B } })).join("\n");
    expect(said).toContain("OSPF: area 0 on");
    expect(said).toContain("new key");
    expect(said).toContain("this hotel is AS 65010");
    expect(said).toContain("172.21.0.0/16");
    expect(said).not.toContain(B);
    expect(describeChanges(plan(), { ...plan(), routing: undefined })).toEqual(["Stop swapping routes with other routers"]);
  });
  // Captured from FRR 8.4 in test/routing.sh, shortened.
  it("reads what the routers say", () => {
    const ospf = '{"neighbors":{"192.168.77.1":[{"state":"Full/DR","nbrState":"Full/DR","upTimeInMsec":9828,"address":"10.10.40.254","ifaceAddress":"10.10.40.254"}],"10.0.0.9":[{"nbrState":"ExStart/DR","ifaceAddress":"10.10.40.9"}]}}';
    const bgp = '{"peers":{"198.51.100.1":{"peerUptimeMsec":51000,"pfxRcd":1,"state":"Established"},"198.51.100.3":{"peerUptimeMsec":0,"pfxRcd":0,"state":"Active"}}}';
    const table = '{"0.0.0.0/0":[{"protocol":"ospf","nexthops":[{"ip":"10.10.40.254"}]},{"protocol":"kernel","installed":true,"nexthops":[{"ip":"198.51.100.1"}]}],"172.21.0.0/16":[{"protocol":"bgp","installed":true,"nexthops":[{"ip":"198.51.100.1"}]}],"10.10.40.0/24":[{"protocol":"ospf","nexthops":[{"directlyConnected":true}]}]}';
    expect(parseRouting(ospf, bgp, table)).toEqual({
      neighbours: [{ kind: "ospf", address: "10.10.40.254", up: true, seconds: 9, routes: null }, { kind: "ospf", address: "10.10.40.9", up: false, seconds: null, routes: null },
        { kind: "bgp", address: "198.51.100.1", up: true, seconds: 51, routes: 1 }, { kind: "bgp", address: "198.51.100.3", up: false, seconds: null, routes: null }],
      routes: [{ to: "0.0.0.0/0", kind: "ospf", used: false, via: "10.10.40.254" }, { to: "172.21.0.0/16", kind: "bgp", used: true, via: "198.51.100.1" }], total: 2 });
    expect(parseRouting("", "", "{}")).toEqual({ neighbours: [], routes: [], total: 0 });
  });
});
