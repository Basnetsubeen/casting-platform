import { expect, it } from "vitest";
import { networksOf } from "../src/networks.js";

it("treats a guest VLAN as guests and keeps TV VLANs as they were", () => {
  const { networks } = networksOf([{ role: "VLAN_TRUNK", interfaceName: "port3", tags: [
    { id: 30, subnet: "10.10.30.0/24" }, { id: 120, subnet: "10.20.0.0/22", service: "GUEST", name: "Conference" }, { id: 130, subnet: "10.30.0.0/24", service: "LAN" }] }]);
  expect(networks).toEqual([
    { id: "vlan30", role: "VLAN_TRUNK", subnet: "10.10.30.0/24" },
    { id: "vlan120", role: "HOTSPOT", subnet: "10.20.0.0/22", name: "Conference" },
    { id: "vlan130", role: "LAN", subnet: "10.30.0.0/24" },
  ]);
});
