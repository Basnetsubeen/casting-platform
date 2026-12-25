import { expect, it } from "vitest";
import { networksOf } from "../src/networks.js";
import { nftRuleset } from "../src/nft.js";
import { DEFAULT_POLICY } from "../src/policy.js";

it("treats a guest VLAN as guests and keeps TV VLANs as they were", () => {
  const { networks } = networksOf([{ role: "VLAN_TRUNK", interfaceName: "port3", tags: [
    { id: 30, subnet: "10.10.30.0/24" }, { id: 120, subnet: "10.20.0.0/22", service: "GUEST", name: "Conference" }, { id: 130, subnet: "10.30.0.0/24", service: "LAN" }] }]);
  expect(networks).toEqual([
    { id: "vlan30", role: "VLAN_TRUNK", subnet: "10.10.30.0/24", otherDhcp: true },
    { id: "vlan120", role: "HOTSPOT", subnet: "10.20.0.0/22", name: "Conference" },
    { id: "vlan130", role: "LAN", subnet: "10.30.0.0/24", otherDhcp: true },
  ]);
});
it("expects another address server where the gateway gives none, and watches for one everywhere else", () => {
  const { networks, wans } = networksOf([{ role: "WAN", interfaceName: "port1" }, { role: "HOTSPOT", interfaceName: "port2", subnet: "10.10.20.0/24" }, { role: "VLAN_TRUNK", interfaceName: "port3", tags: [
    { id: 120, subnet: "10.20.0.0/24", service: "GUEST", dhcp: false }, { id: 130, subnet: "10.30.0.0/24", service: "LAN", pool: { start: "10.30.0.9", end: "10.30.0.99" } }] }]);
  const rules = nftRuleset({ networks, wans, queues: 1, policy: { ...DEFAULT_POLICY, autoIsolate: true }, isolated: [] });
  expect(rules).toContain('iifname { "port2", "vlan130" } udp sport 67 udp dport 68');
});
