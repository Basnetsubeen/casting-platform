import { describe, expect, it } from "vitest";
import { dnsmasqConf, guestEntries, guestNetworks, nftRuleset } from "../src/generators.js";
import type { PortRoleEntry } from "../src/types.js";

const pool = { start: "10.20.0.20", end: "10.20.3.200", lease: 7200 };
const ports: PortRoleEntry[] = [
  { role: "WAN", interfaceName: "port1" },
  { role: "HOTSPOT", interfaceName: "port2", subnet: "10.10.20.0/24" },
  { role: "VLAN_TRUNK", interfaceName: "port3", tags: [
    { id: 30, subnet: "10.10.30.0/24" },
    { id: 120, service: "GUEST", subnet: "10.20.0.0/22", pool: { ...pool, domain: "guest.hotel.example",
      options: [{ code: 42, value: "10.20.0.5, 10.20.0.6" }, { code: 43, value: "01:04:0a:1e:00:09" }, { code: 66, value: "phones.example.com" }],
      reserved: [{ name: "Printer", mac: "00:11:22:33:44:55", address: "10.20.0.10" }] } },
    { id: 130, service: "LAN", subnet: "10.30.0.0/24" },
  ] },
];
const nets = () => guestNetworks(guestEntries(ports, { servers: ["9.9.9.9"] }));

describe("guest networks on VLANs", () => {
  it("gives each guest VLAN its own sign-in page, addresses and speed limiter, and no other VLAN", () => {
    expect(nets().map((n) => [n.guestIf, n.subnet, n.ifb, n.portalUrl])).toEqual([
      ["port2", "10.10.20.0/24", undefined, "http://10.10.20.1:5173/?view=portal"],
      ["vlan120", "10.20.0.0/22", "ifb-vlan120", "http://10.20.0.1:5173/?view=portal"],
    ]);
    const rules = nftRuleset(nets(), [{ mac: "aa:bb:cc:dd:ee:ff", ip: "10.20.1.9", downKbps: 1, upKbps: 1 }]);
    expect(rules).toContain('iifname "vlan120" oifname "port1" ether saddr . ip saddr != @allowed_1 drop');
    expect(rules).not.toMatch(/vlan30|vlan130/);
  });
  it("works when every guest network is on a VLAN", () => {
    expect(guestNetworks(guestEntries(ports.filter((p) => p.role !== "HOTSPOT"))).map((n) => n.guestIf)).toEqual(["vlan120"]);
  });
  it("hands out the network's own options and fixed addresses, and keeps the sign-in ones", () => {
    const conf = dnsmasqConf(nets());
    expect(conf).toContain("dhcp-range=set:vlan120,10.20.0.20,10.20.3.200,255.255.252.0,7200s");
    expect(conf).toContain("dhcp-option=tag:vlan120,option:dns-server,10.20.0.1");
    expect(conf).toContain("dhcp-option=tag:vlan120,option:domain-name,guest.hotel.example");
    expect(conf).toContain("dhcp-option=tag:vlan120,42,10.20.0.5,10.20.0.6");
    expect(conf).toContain("dhcp-option=tag:vlan120,43,01:04:0a:1e:00:09");
    expect(conf).toContain('dhcp-option=tag:vlan120,66,"phones.example.com"');
    expect(conf).toContain("dhcp-host=00:11:22:33:44:55,10.20.0.10");
  });
  it.each([
    [{ options: [{ code: 3, value: "10.20.0.9" }] }],
    [{ options: [{ code: 66, value: "a\"\ndhcp-script=/x" }] }],
    [{ reserved: [{ name: "x", mac: "00:11:22:33:44:55\ndhcp-script=/x", address: "10.20.0.10" }] }],
    [{ reserved: [{ name: "x", mac: "00:11:22:33:44:55", address: "10.99.0.10" }] }],
    [{ domain: "x\nserver=6.6.6.6" }],
  ])("never writes an unchecked value into dnsmasq: %j", (change) => {
    expect(() => guestNetworks([ports[0], { role: "HOTSPOT", interfaceName: "vlan120", subnet: "10.20.0.0/22", pool: { ...pool, ...change } }])).toThrow(/DHCP/);
  });
});

it("relays a guest VLAN to staff DHCP without serving its own pool or affecting the local guest port", () => {
  const config = structuredClone(ports);
  config.push({role:"CORPORATE",interfaceName:"port5",subnet:"10.10.40.0/24"});
  const tag = config[2].tags![1];
  tag.dhcp = false;
  tag.relay = ["10.10.40.8","10.10.40.9"];
  const conf = dnsmasqConf(guestNetworks(guestEntries(config)));
  expect(conf).toContain("dhcp-relay=10.20.0.1,10.10.40.8,port5");
  expect(conf).toContain("dhcp-relay=10.20.0.1,10.10.40.9,port5");
  expect(conf).toContain("dhcp-range=set:port2");
  expect(conf).not.toContain("dhcp-range=set:vlan120");
  expect(conf).not.toContain("no-dhcp-interface=vlan120");
  tag.relay=["10.10.40.8\nport=1"];
  expect(()=>guestNetworks(guestEntries(config))).toThrow();
});
