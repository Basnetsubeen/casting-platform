import { describe, expect, it } from "vitest";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones, networks, type PortsConfig, type VlanNetwork } from "../src/types.js";

const all = ["port1", "port2", "port3", "port4", "port5", "port6"];
const conference: VlanNetwork = { id: 120, name: "Conference Wi-Fi", service: "GUEST", subnet: "10.20.0.0/22", internet: true };
const phones: VlanNetwork = { id: 130, name: "Phones", service: "LAN", subnet: "10.30.0.0/24", internet: false, pool: { start: "10.30.0.20", end: "10.30.0.200", lease: 86400 } };
function plan(...tags: VlanNetwork[]): PortsConfig {
  const c = firstBootPlan(all, zones);
  const trunk = c.ports.find((p) => p.role === "VLAN_TRUNK")!;
  trunk.tags = [...trunk.tags!, ...tags];
  trunk.vlanIds = trunk.tags.map((t) => t.id);
  return c;
}
const rules = (c: PortsConfig) => generateNftablesRuleset(c, zones).split("\n").map((l) => l.trim());
const file = (c: PortsConfig, name: string) => generateNetworkdFiles(c, zones).find((f) => f.filename === name)!.content;

describe("networks created on VLANs", () => {
  it("treats a guest VLAN like the guest port: sign-in page and DHCP in, other networks out", () => {
    const c = plan(conference);
    expect(checkPlan(c)).toEqual([]);
    const made = rules(c);
    expect(made).toContain('iifname "vlan120" tcp dport 8080 accept comment "Captive portal responder"');
    expect(made).toContain('iifname "vlan120" ip saddr != 10.20.0.0/22 drop;');
    expect(made).toContain('iifname "vlan120" oifname "port2" drop;');
    expect(made).toContain('iifname "port2" oifname "vlan120" drop;');
    expect(made).toContain('iifname "vlan120" oifname "port1" ip saddr 10.20.0.0/22 accept;');
    // The portal hands out guest addresses, so networkd must not.
    expect(file(c, "20-vlan120.network")).not.toContain("DHCPServer");
  });

  it("bounds isolation checks on large properties and checks source and interface before established traffic", () => {
    const tags = Array.from({length:48}, (_, i) => ({
      ...conference, id:200+i, name:"Floor " + i, subnet:"10.80." + i + ".0/24",
    }));
    const c = plan(...tags);
    expect(checkPlan(c)).toEqual([]);
    const made = rules(c);
    const forward = made.slice(made.indexOf("chain forward {"));
    const early = forward.slice(0, forward.indexOf("ct state established,related accept;"));
    expect(early.length).toBeLessThan(12);
    expect(early.join()).toContain("iifname . ip saddr != @guest_prefix counter drop");
    expect(early.join()).toContain("iifname . oifname != @guest_local counter drop");
    const prefix = made.find(l => l.startsWith("set guest_prefix "))!;
    const pairs = made.find(l => l.startsWith("set guest_local "))!;
    for (const tag of tags) {
      expect(prefix).toContain('"vlan' + tag.id + '" . ' + tag.subnet);
      expect(pairs).toContain('"vlan' + tag.id + '" . "vlan' + tag.id + '"');
    }
    expect(pairs).not.toContain('"port2" . "vlan200"');
  });

  it("never opens the TV apps or the channel multicast to a guest VLAN", () => {
    const made = rules(plan(conference)).filter((l) => l.includes('"vlan120"'));
    expect(made.join("\n")).not.toMatch(/IPTV|IGMP|TV ->/);
  });

  it("keeps a private VLAN closed, with its own DHCP", () => {
    const c = plan(phones);
    expect(checkPlan(c)).toEqual([]);
    const mine = rules(c).filter((l) => l.includes('"vlan130"') && !l.includes("@refused"));
    expect(mine).toEqual(['iifname "vlan130" udp dport 67 accept']);
    expect(file(c, "20-vlan130.network")).toContain("PoolOffset=20\nPoolSize=181");
  });

  it("leaves TV VLANs from before exactly as they were", () => {
    const old = firstBootPlan(all, zones);
    expect(networks(old).find((n) => n.id === "vlan30")).toMatchObject({ role: "IPTV", internet: false });
    expect(rules(old)).toContain('iifname "vlan30" udp dport 67 accept comment "DHCP"');
  });

  it.each([
    ["sign-in settings on a private VLAN", { ...phones, preAuthSites: ["pay.example.com"] }, /VLAN 130/],
    ["a guest network too large to shape", { ...conference, subnet: "10.0.0.0/12" }, /\/16 to \/27/],
    ["an overlap with the staff network", { ...conference, subnet: "10.10.40.0/24" }, /overlaps/],
    ["a name that could break a file", { ...conference, name: "x\nAddress=1.1.1.1/8" }, /name/i],
  ])("refuses %s", (_, tag, message) => {
    expect(checkPlan(plan(tag as VlanNetwork)).join()).toMatch(message);
  });
});

describe("DHCP settings", () => {
  const full: VlanNetwork = {
    ...phones,
    pool: {
      ...phones.pool!, dns: ["10.30.0.5"], domain: "voice.hotel.example",
      options: [{ code: 42, value: "10.30.0.6" }, { code: 66, value: "https://phones.example.com/cfg" }, { code: 150, value: "10.30.0.7, 10.30.0.8" }, { code: 43, value: "01:04:0a:1e:00:09" }],
      reserved: [{ name: "Switchboard", mac: "00:11:22:33:44:55", address: "10.30.0.10" }],
    },
  };
  it("writes DNS, domain, phone and controller options, and fixed addresses", () => {
    const c = plan(full);
    expect(checkPlan(c)).toEqual([]);
    const text = file(c, "20-vlan130.network");
    expect(text).toContain("DNS=10.30.0.5");
    expect(text).toContain("SendOption=15:string:voice.hotel.example");
    expect(text).toContain("SendOption=42:string:\\x0a\\x1e\\x00\\x06");
    expect(text).toContain("SendOption=66:string:https://phones.example.com/cfg");
    expect(text).toContain("SendOption=150:string:\\x0a\\x1e\\x00\\x07\\x0a\\x1e\\x00\\x08");
    // SendOption=43 crashes networkd 252 on the first request (test/dhcp-options.sh).
    expect(text).toContain("SendVendorOption=1:string:\\x0a\\x1e\\x00\\x09");
    expect(text).not.toContain("SendOption=43");
    expect(text).toContain("[DHCPServerStaticLease]\nMACAddress=00:11:22:33:44:55\nAddress=10.30.0.10");
    // The DNS line belongs to the DHCP server, not to the gateway's own lookups.
    expect(text.indexOf("DNS=10.30.0.5")).toBeGreaterThan(text.indexOf("[DHCPServer]"));
  });
  it.each([
    ["router as a custom option", { options: [{ code: 3, value: "10.30.0.9" }] }, /option/i],
    ["a line break in an option", { options: [{ code: 66, value: "a\nDNS=6.6.6.6" }] }, /option/i],
    ["controller bytes that are not fields", { options: [{ code: 43, value: "01:09:0a" }] }, /option/i],
    ["the same option twice", { options: [{ code: 66, value: "a" }, { code: 66, value: "b" }] }, /Duplicate/],
    ["an address outside the network", { reserved: [{ name: "Phone", mac: "00:11:22:33:44:55", address: "10.99.0.4" }] }, /fixed address/i],
    ["two devices on one address", { reserved: [{ name: "A", mac: "00:11:22:33:44:55", address: "10.30.0.10" }, { name: "B", mac: "00:11:22:33:44:56", address: "10.30.0.10" }] }, /Duplicate/],
  ])("refuses %s", (_, change, message) => {
    expect(checkPlan(plan({ ...phones, pool: { ...phones.pool!, ...change } })).join()).toMatch(message);
  });
  it("refuses another DNS server for guests, because sign-in needs this gateway", () => {
    expect(checkPlan(plan({ ...conference, pool: { start: "10.20.0.20", end: "10.20.3.200", lease: 3600, dns: ["9.9.9.9"] } })).join()).toMatch(/Guest DNS/);
  });
});

it("relays guest DHCP only to fixed staff addresses and never in parallel with its own server", () => {
  const c = plan({...conference, dhcp:false, relay:["10.10.40.9","10.10.40.10"]});
  expect(checkPlan(c)).toEqual([]);
  const vlan = c.ports.flatMap(p=>p.tags??[]).find(t=>t.id===120)!;
  for (const ip of ["10.10.40.1","10.10.40.255","10.20.0.2","192.0.2.1"]) {
    vlan.relay = [ip];
    expect(checkPlan(c).join()).toMatch(/relay/);
  }
  vlan.relay = ["10.10.40.9"];
  delete vlan.dhcp;
  expect(checkPlan(c).join()).toMatch(/relay/);
});
