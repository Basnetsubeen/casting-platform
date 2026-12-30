import { nameSet } from "../src/types.js";
import { describe, expect, it } from "vitest";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

const all = ["port1", "port2", "port3", "port4", "port5", "port6"];
const base = (change: Partial<PortsConfig> = {}): PortsConfig => {
  const c = firstBootPlan(all, zones);
  c.ports[0].staticWan = { address: "198.51.100.2/28", gateway: "198.51.100.1", dns: ["9.9.9.9"] };
  c.ports[3] = { portId: "port4", interfaceName: "port4", role: "LAN", mode: "ACCESS", vlanIds: [], subnet: "10.10.60.0/24", internet: false };
  return { ...c, ...change };
};
const twoLines = (change: Partial<PortsConfig> = {}) => {
  const c = base(change);
  c.ports[0].uplink = { target: "198.51.100.1", port: 443, weight: 1, tier: 1 };
  c.ports[3] = { portId: "port4", interfaceName: "port4", role: "WAN", mode: "ACCESS", vlanIds: [], staticWan: { address: "203.0.113.2/24", gateway: "203.0.113.1", dns: ["9.9.9.9"] }, uplink: { target: "203.0.113.1", port: 443, weight: 1, tier: 2 } };
  return c;
};
/** Without the connection tag, which objects.test.ts checks. */
const rules = (c: PortsConfig) => generateNftablesRuleset(c, zones).replace(/ct mark set ct mark or 0x00[0-9a-f]{6} /g, "").split("\n").map((l) => l.trim());
const file = (c: PortsConfig, name: string) => generateNetworkdFiles(c, zones).find((f) => f.filename === name)?.content;
const policy = { name: "Doors to server", from: "port4", to: "port5", protocol: "tcp" as const, port: 443, action: "accept" as const };

describe("device access", () => {
  const asks = (c: PortsConfig) => rules(c).filter((l) => l.includes("1812"));
  it("lets access points ask only from the networks chosen for them", () => {
    const c = base();
    expect(asks(c)).toEqual([]);
    c.ports[3].access = true;
    expect(checkPlan(c)).toEqual([]);
    expect(asks(c)).toEqual(['iifname "port4" ip saddr 10.10.60.0/24 udp dport { 1812, 1813 } accept comment "Access points and switches"']);
  });
  it("never lets guests ask", () => {
    const c = base();
    c.ports.find((p) => p.role === "HOTSPOT")!.access = true;
    expect(checkPlan(c).join()).toMatch(/HOTSPOT/);
  });
});

describe("policies", () => {
  it("opens one service between two private networks and counts its use", () => {
    const c = base({ rules: [policy] });
    expect(checkPlan(c)).toEqual([]);
    expect(rules(c)).toContain('iifname "port4" oifname "port5" ip saddr 10.10.60.0/24 ip daddr 10.10.40.0/24 tcp dport 443 counter accept comment "policy 0";');
  });
  it("covers ranges, every service, source lists and an off switch", () => {
    const c = base({
      addressLists: [{ name: "Doors", entries: ["10.10.60.8/29"] }],
      rules: [{ ...policy, portEnd: 450, sourceList: "Doors" }, { ...policy, protocol: "any", port: undefined }, { ...policy, port: 22, off: true }],
    });
    expect(checkPlan(c)).toEqual([]);
    const made = rules(c);
    expect(made).toContain('iifname "port4" oifname "port5" ip saddr { 10.10.60.8/29 } ip daddr 10.10.40.0/24 tcp dport 443-450 counter accept comment "policy 0";');
    expect(made).toContain('iifname "port4" oifname "port5" ip saddr 10.10.60.0/24 ip daddr 10.10.40.0/24 counter accept comment "policy 1";');
    expect(made.join()).not.toContain("policy 2");
  });
  it("can let a closed network reach one internet service", () => {
    const c = base({ rules: [{ ...policy, to: "port1", protocol: "udp", port: 123 }] });
    expect(checkPlan(c)).toEqual([]);
  });
  it.each([
    ["guests into the staff network", { from: "port2" }, /Guests/],
    ["anyone into the guest network", { to: "port2" }, /Guests/],
    ["the internet as a source", { from: "port1" }, /inside/],
    ["a network to itself", { to: "port4" }, /different/],
    ["a service without a port", { port: undefined }, /port/],
    ["a backwards range", { portEnd: 80 }, /range/i],
    ["a network that does not exist", { from: "vlan999" }, /inside/],
  ])("refuses %s", (_, change, message) => {
    expect(checkPlan(base({ rules: [{ ...policy, ...change }] })).join()).toMatch(message);
  });
});

describe("address translation", () => {
  const nat = [{ name: "Staff", from: "port5", wan: "port1", address: "198.51.100.5" }];
  it("sends a network out on its own public address, before the shared one", () => {
    const c = base({ nat });
    expect(checkPlan(c)).toEqual([]);
    const made = rules(c);
    const own = made.indexOf('oifname "port1" ip saddr 10.10.40.0/24 snat to 198.51.100.5;');
    expect(own).toBeGreaterThan(0);
    expect(own).toBeLessThan(made.indexOf('oifname "port1" masquerade;'));
    expect(file(c, "10-port1.network")).toContain("Address=198.51.100.5/28");
  });
  it("forwards a port on a second public address, even one this device uses itself", () => {
    const c = base({ forwards: [{ name: "Mail", protocol: "tcp", port: 22, to: "10.10.40.10", toPort: 22, wan: "port1", address: "198.51.100.6" }] });
    expect(checkPlan(c)).toEqual([]);
    expect(rules(c)).toContain('iifname "port1" ip daddr 198.51.100.6 tcp dport 22 dnat to 10.10.40.10:22;');
    expect(file(c, "10-port1.network")).toContain("Address=198.51.100.6/28");
  });
  it.each([
    ["an address the provider did not give", "192.0.2.5", /inside/],
    ["the provider's router", "198.51.100.1", /another/],
    ["the broadcast address", "198.51.100.15", /inside/],
  ])("refuses %s", (_, address, message) => {
    expect(checkPlan(base({ nat: [{ ...nat[0], address }] })).join()).toMatch(message);
  });
});

describe("one-to-one addresses", () => {
  const one = { name: "PMS server", wan: "port1", address: "198.51.100.7", to: "10.10.40.20", tcp: ["443", "8000-8010"], udp: ["5060"] };
  it("gives one device its own public address both ways, with only the listed ports open", () => {
    const c = base({ mappings: [{ ...one, sources: ["192.0.2.0/24"] }], nat: [{ name: "Staff", from: "port5", wan: "port1", address: "198.51.100.5" }] });
    expect(checkPlan(c)).toEqual([]);
    const made = rules(c);
    expect(made).toContain('iifname "port1" ip daddr 198.51.100.7 ip saddr { 192.0.2.0/24 } tcp dport { 443, 8000-8010 } dnat to 10.10.40.20;');
    expect(made).toContain('iifname "port1" oifname "port5" ip saddr { 192.0.2.0/24 } ip daddr 10.10.40.20 udp dport { 5060 } ct status dnat accept;');
    const own = made.indexOf('oifname "port1" ip saddr 10.10.40.20 snat to 198.51.100.7;');
    expect(own).toBeGreaterThan(0);
    expect(own).toBeLessThan(made.indexOf('oifname "port1" ip saddr 10.10.40.0/24 snat to 198.51.100.5;'));
    expect(file(c, "10-port1.network")).toContain("Address=198.51.100.7/28");
  });
  it("opens nothing from outside until ports are listed, and keeps the device on its line", () => {
    const c = twoLines({ mappings: [{ ...one, tcp: undefined, udp: undefined }] });
    expect(checkPlan(c)).toEqual([]);
    expect(rules(c).join()).not.toContain("dnat to");
    expect(rules(c)).toContain('iifname "port5" ip saddr 10.10.40.20 ct state new ct mark set 0x01000000 meta mark set 0x01000000 accept;');
  });
  it.each([
    ["the line's own address", { address: "198.51.100.2" }, /own address/],
    ["an address another rule uses", { address: "198.51.100.5" }, /already used/],
    ["a device on the guest network", { to: "10.10.20.20" }, /Choose a device/],
    ["this device", { to: "10.10.40.1" }, /not this one/],
    ["ports that overlap", { tcp: ["80-90", "85"] }, /port once/],
    ["a backwards range", { tcp: ["90-80"] }, /low to high/],
    ["a port that does not exist", { udp: ["70000"] }, /65535/],
    ["words for a port", { tcp: ["https"] }, /443/],
  ])("refuses %s", (_, change, message) => {
    expect(checkPlan(base({ mappings: [{ ...one, ...change }], nat: [{ name: "Staff", from: "port5", wan: "port1", address: "198.51.100.5" }] })).join()).toMatch(message);
  });
});

describe("internet line rules", () => {
  const steering = [{ name: "Staff on fibre", from: "port5", wan: "port4", protocol: "tcp" as const, port: 443 }];
  it("marks matching connections for a line and keeps their replies on it", () => {
    const c = twoLines({ steering });
    expect(checkPlan(c)).toEqual([]);
    const made = rules(c);
    expect(made).toContain('iifname "port5" ct state new tcp dport 443 ct mark set 0x04000000 meta mark set 0x04000000 accept;');
    expect(made).toContain('iifname "port4" ct state new ct mark set 0x04000000;');
    expect(made).toContain('iifname != { "port1", "port4" } meta mark set ct mark and 0x07000000;');
  });
  it("can keep a network off every other line", () => {
    const c = twoLines({ steering: [{ name: "Guests", from: "port2", wan: "port1", only: true }] });
    expect(checkPlan(c)).toEqual([]);
    expect(rules(c)).toContain('iifname "port2" oifname { "port4" } drop;');
  });
  it("allows port forwarding on either line", () => {
    const c = twoLines({ forwards: [{ name: "Camera", protocol: "tcp", port: 8443, to: "10.10.40.10", toPort: 443, wan: "port4" }] });
    expect(checkPlan(c)).toEqual([]);
    expect(rules(c)).toContain('iifname "port4" oifname "port5" ip daddr 10.10.40.10 tcp dport 443 ct status dnat counter accept comment "forward 0";');
  });
  it("sends an app through a line by the names it looks up", () => {
    const app = { name: "Films on line two", from: "port2", wan: "port4", sites: ["nflxvideo.net", "netflix.com"] };
    const c = twoLines({ steering: [app] });
    expect(checkPlan(c)).toEqual([]);
    // portal-service makes the same name, because it fills the set.
    expect(nameSet(["example.com"])).toBe("names_a379a6f6ee");
    expect(rules(c)).toContain(`set ${nameSet(app.sites)} { type ipv4_addr; flags timeout; timeout 1d; size 65535; }`);
    expect(rules(c)).toContain(`iifname "port2" ct state new ip daddr @${nameSet(app.sites)} ct mark set 0x04000000 meta mark set 0x04000000 accept;`);
    expect(nameSet([...app.sites].reverse())).toBe(nameSet(app.sites));
    const refuse = (change: object) => checkPlan(twoLines({ steering: [{ ...app, ...change }] })).join();
    expect(refuse({ from: "port5" })).toMatch(/guest network/);
    expect(refuse({ only: true })).toMatch(/another line/);
    expect(refuse({ sites: ["netflix.com/4#inet#x#y"] })).not.toBe("");
    expect(refuse({ destinationList: "Banks" })).toMatch(/not both/);
  });
  it("keeps every connection on the line it began with, and sends calls to the best line", () => {
    const c = twoLines({ steering: [{ name: "Calls", from: "port5", wan: "best", protocol: "udp", port: 3478 }] });
    expect(checkPlan(c)).toEqual([]);
    const made = generateNftablesRuleset(c, zones);
    expect(made).toContain('iifname "port5" ct state new udp dport 3478 goto best_line;');
    expect(made).toContain("chain best_line {\n    ct mark set 0x01000000 meta mark set 0x01000000 accept;");
    expect(made).toContain('oifname "port4" ct state new ct mark and 0x07000000 == 0 ct mark set ct mark or 0x04000000;');
    expect(checkPlan(twoLines({ steering: [{ name: "Calls", from: "port5", wan: "best", only: true }] })).join()).toMatch(/best line/);
  });
  it("adds nothing with one line, and refuses rules that need two", () => {
    expect(rules(base()).join()).not.toContain("ct mark");
    expect(checkPlan(base({ steering: [{ ...steering[0], wan: "port1" }] })).join()).toMatch(/two internet/);
  });
});

describe("VPN", () => {
  const key = (c: string) => c.repeat(42) + "A=";
  const vpn = {
    port: 51821, subnet: "10.99.0.0/24",
    staff: [{ name: "Engineer laptop", publicKey: key("a"), address: "10.99.0.10", access: ["port5"] }],
    sites: [{ name: "Sister hotel", publicKey: key("b"), endpoint: "vpn.example.com:51821", networks: ["172.20.0.0/16"], access: ["port5"] }],
  };
  it("lets each person and hotel reach only the networks chosen for them", () => {
    const c = base({ vpn });
    expect(checkPlan(c)).toEqual([]);
    const made = rules(c);
    expect(made).toContain('iifname "port1" udp dport 51821 accept comment "VPN";');
    expect(made).toContain('iifname "wg-hotel" oifname "port5" ip saddr 10.99.0.10 ip daddr 10.10.40.0/24 accept;');
    expect(made).toContain('iifname "wg-hotel" oifname "port5" ip saddr { 172.20.0.0/16 } ip daddr 10.10.40.0/24 accept;');
    expect(made).toContain('iifname "port5" oifname "wg-hotel" ip saddr 10.10.40.0/24 ip daddr { 172.20.0.0/16 } accept;');
    const netdev = file(c, "30-wg-hotel.netdev")!;
    expect(netdev).toContain("PrivateKeyFile=/etc/network-config-service/vpn.key");
    expect(netdev).toContain("AllowedIPs=10.99.0.10/32");
    expect(netdev).toContain("Endpoint=vpn.example.com:51821\nPersistentKeepalive=25");
    expect(file(c, "30-wg-hotel.network")).toContain("Address=10.99.0.1/24");
    expect(file(c, "30-wg-hotel.network")).toContain("Destination=172.20.0.0/16");
  });
  it("adds nothing to a gateway without a VPN", () => {
    expect(rules(base()).join()).not.toContain("wg-hotel");
    expect(file(base(), "30-wg-hotel.netdev")).toBeUndefined();
  });
  it.each([
    ["the guest network", { staff: [{ ...vpn.staff[0], access: ["port2"] }] }, /guest/i],
    ["another hotel's network that is also used here", { sites: [{ ...vpn.sites[0], networks: ["10.10.0.0/16"] }] }, /overlaps/],
    ["a key that is not a key", { staff: [{ ...vpn.staff[0], publicKey: "abc\nEndpoint=x" }] }, /VPN/],
    ["one key for two people", { staff: [vpn.staff[0], { ...vpn.staff[0], name: "Two", address: "10.99.0.11" }] }, /Duplicate/],
    ["an address outside the VPN", { staff: [{ ...vpn.staff[0], address: "10.98.0.10" }] }, /address/],
    ["the support VPN's port", { port: 51820 }, /51820/],
  ])("refuses %s", (_, change, message) => {
    expect(checkPlan(base({ vpn: { ...vpn, ...change } })).join()).toMatch(message);
  });
});

describe("what a wide policy is used for", () => {
  it("notes the services of a policy that opens everything between two networks, and of no other", () => {
    const wide = { from: "port4", to: "port5", protocol: "any" as const, action: "accept" as const };
    const text = rules(base({ rules: [policy, wide, { ...wide, to: "port1" }, { ...wide, action: "drop" }, { ...wide, off: true }] }));
    const noted = text.findIndex((l) => l.includes("@policy_1_uses"));
    expect(text[noted]).toBe('iifname "port4" oifname "port5" ip saddr 10.10.60.0/24 ip daddr 10.10.40.0/24 meta l4proto { tcp, udp } add @policy_1_uses { meta l4proto . th dport };');
    expect(text[noted + 2]).toContain('comment "policy 1"');
    expect(text.filter((l) => /_uses|_other/.test(l) && !l.includes("policy_1_"))).toEqual([]);
  });
});
