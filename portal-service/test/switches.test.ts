import { describe, expect, it } from "vitest";
import { dnsmasqConf, guestEntries, guestNetworks, nftRuleset, tcSetupCommands } from "../src/generators.js";
import type { PortRoleEntry } from "../src/types.js";

const qos = { downKbps: 50_000, upKbps: 10_000, priorityKbps: 5_000 };
const nets = (cafe: object) => guestNetworks(guestEntries([
  { role: "WAN", interfaceName: "port1" },
  { role: "HOTSPOT", interfaceName: "port2", subnet: "10.10.20.0/24" },
  { role: "VLAN_TRUNK", interfaceName: "port3", tags: [{ id: 120, service: "GUEST", subnet: "10.20.0.0/24", ...cafe }] },
] as PortRoleEntry[]));

describe("switches on a guest network", () => {
  it("without sign-in nobody is held or sent to the page, and other guest networks still are", () => {
    const rules = nftRuleset(nets({ signIn: false }), []);
    expect(rules).not.toMatch(/vlan120.*(dnat|!= @)/);
    expect(rules).toContain('iifname "port2" oifname "port1" ether saddr . ip saddr != @allowed drop');
    // Phones look for option 114 to know there is a page.
    expect(dnsmasqConf(nets({ signIn: false }))).not.toContain("tag:vlan120,114");
  });
  it("a blocked device stays blocked where there is no sign-in", () => {
    const rules = nftRuleset(nets({ signIn: false }), [], ["aa:bb:cc:dd:ee:ff"]);
    expect(rules).toContain("elements = { aa:bb:cc:dd:ee:ff }");
    expect(rules).toContain('iifname "vlan120" ether saddr @blocked drop');
  });
  it("still shares the network's speed budget without sign-in", () => {
    const setup = tcSetupCommands(nets({ signIn: false, qos })[1]).map((c) => c.join(" "));
    expect(setup).toContain("tc qdisc add dev vlan120 root handle 1: htb default fffe");
    expect(setup.find((c) => c.includes("dev vlan120") && c.includes("classid 1:fffe"))).toContain("parent 1:ffff");
    expect(setup.find((c) => c.includes("classid 1:fffe") && c.includes("ifb"))).toContain("ceil 10000kbit");
  });
  it("hands out no addresses with DHCP off, but still answers names", () => {
    const conf = dnsmasqConf(nets({ dhcp: false }));
    expect(conf).toContain("interface=vlan120\nno-dhcp-interface=vlan120");
    expect(conf).not.toMatch(/tag:vlan120|set:vlan120/);
    expect(conf).toContain("dhcp-range=set:port2");
  });
});
