import { describe, expect, it } from "vitest";
import { describeChanges } from "../src/describe.js";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig, type VlanNetwork } from "../src/types.js";

const cafe: VlanNetwork = { id: 120, name: "Cafe", service: "GUEST", subnet: "10.20.0.0/24", internet: true };
const phones: VlanNetwork = { id: 130, name: "Phones", service: "LAN", subnet: "10.30.0.0/24", internet: true, pool: { start: "10.30.0.20", end: "10.30.0.200", lease: 86400 } };
function plan(...tags: VlanNetwork[]): PortsConfig {
  const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones), trunk = c.ports.find((p) => p.role === "VLAN_TRUNK")!;
  trunk.tags = [...trunk.tags!, ...tags];
  trunk.vlanIds = trunk.tags.map((t) => t.id);
  return c;
}
const rules = (c: PortsConfig) => generateNftablesRuleset(c, zones);
/** The lines of one chain, in order. */
const chain = (c: PortsConfig, name: string, table = "table inet hotelgw {") => rules(c).split(table + "\n")[1].split(`chain ${name} {`)[1].split("\n  }")[0].split("\n").map((l) => l.trim()).filter(Boolean);
const file = (c: PortsConfig, name: string) => generateNetworkdFiles(c, zones).find((f) => f.filename === name)!.content;

describe("the switches on each network", () => {
  it("leaves every hotel as it was until someone uses one", () => {
    const c = plan(cafe, phones);
    expect(checkPlan(c)).toEqual([]);
    expect(chain(c, "postrouting", "table ip hotelgw_nat {")).toEqual(["type nat hook postrouting priority 100;", 'oifname "port1" masquerade;']);
  });

  it("NAT off lets a network keep its own addresses, and only that one", () => {
    const c = plan(cafe, { ...phones, nat: false });
    expect(checkPlan(c)).toEqual([]);
    expect(chain(c, "postrouting", "table ip hotelgw_nat {").slice(1)).toEqual(['oifname "port1" ip saddr 10.30.0.0/24 accept;', 'oifname "port1" masquerade;']);
  });

  it("a network without NAT can't also have a public address of its own", () => {
    const c = plan({ ...phones, nat: false });
    c.ports[0].staticWan = { address: "198.51.100.2/28", gateway: "198.51.100.1", dns: ["9.9.9.9"] };
    c.nat = [{ name: "Phones", from: "vlan130", wan: "port1", address: "198.51.100.5" }];
    expect(checkPlan(c).join()).toMatch(/NAT is off/);
  });

  it("a network that is off passes nothing, not even connections already open", () => {
    const c = plan(cafe, { ...phones, off: true });
    expect(checkPlan(c)).toEqual([]);
    expect(chain(c, "input").slice(0, 2)).toEqual(["type filter hook input priority 0; policy drop;", 'iifname "vlan130" drop comment "Network is off";']);
    expect(chain(c, "forward").slice(1, 3)).toEqual(['iifname "vlan130" drop comment "Network is off";', 'oifname "vlan130" drop comment "Network is off";']);
    expect(file(c, "20-vlan130.network")).not.toContain("DHCPServer");
  });

  it("keeps the address range when DHCP is off, so turning it on again brings it back", () => {
    const c = plan({ ...phones, dhcp: false });
    expect(checkPlan(c)).toEqual([]);
    expect(file(c, "20-vlan130.network")).not.toContain("DHCPServer");
    expect(rules(c)).not.toContain('iifname "vlan130" udp dport 67');
  });

  it("never turns off the staff network, which is the way back in", () => {
    const c = plan();
    c.ports.find((p) => p.role === "CORPORATE")!.off = true;
    expect(checkPlan(c).join()).toMatch(/staff network can’t be turned off/i);
  });

  it("only guest networks have a sign-in to turn off", () => {
    expect(checkPlan(plan({ ...cafe, signIn: false }))).toEqual([]);
    expect(checkPlan(plan({ ...phones, signIn: false })).join()).toMatch(/guest network/);
    const c = plan();
    c.ports[0].nat = false;
    expect(checkPlan(c).join()).toMatch(/Incompatible/);
  });

  it("says each change in plain words", () => {
    const was = plan(cafe, phones);
    expect(describeChanges(was, plan({ ...cafe, signIn: false, dhcp: false }, { ...phones, nat: false, off: true }))).toEqual([
      "Change Cafe: sign-in page off, everyone goes straight online, DHCP off",
      "Change Phones: network turned off, NAT off",
    ]);
    expect(describeChanges(plan({ ...cafe, signIn: false, dhcp: false }), plan(cafe))).toEqual(["Change Cafe: sign-in page on, DHCP on"]);
  });
});
