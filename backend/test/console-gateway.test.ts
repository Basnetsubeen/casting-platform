import { expect, it } from "vitest";
import { addNetwork, address, assign, freePorts, freeSubnet, joinedTo, lines, networksOf, nameOf, portableProfile, rename, serviceText, usedBy, type Plan } from "../../cms/app/lib/gateway.js";
import { checkPlan } from "../../network-config-service/src/plan.js";
import { defaultPortsConfig } from "../../network-config-service/src/types.js";

const plan = (): Plan => ({
  version: 2, routes: [], rules: [],
  ports: [
    { portId: "port1", interfaceName: "port1", role: "WAN", mode: "ACCESS", vlanIds: [] },
    { portId: "port2", interfaceName: "port2", role: "HOTSPOT", mode: "ACCESS", vlanIds: [], subnet: "10.10.20.0/24", internet: true },
    { portId: "port3", interfaceName: "port3", role: "VLAN_TRUNK", mode: "TRUNK", vlanIds: [30], tags: [{ id: 30, subnet: "10.10.30.0/24" }] },
    { portId: "port4", interfaceName: "port4", role: "SPARE", mode: "ACCESS", vlanIds: [] },
    { portId: "port5", interfaceName: "port5", role: "CORPORATE", mode: "ACCESS", vlanIds: [], subnet: "10.10.40.0/24", internet: true },
    { portId: "port6", interfaceName: "port6", role: "SPARE", mode: "ACCESS", vlanIds: [] },
  ],
});

it("lists every network with a name people recognise", () => {
  const d = plan();
  d.ports[2].tags!.push({ id: 120, subnet: "10.20.0.0/22", service: "GUEST", name: "Conference", internet: true });
  expect(networksOf(d).map((n) => [n.id, n.name, n.role])).toEqual([
    ["port2", "Guest Wi-Fi", "HOTSPOT"], ["vlan30", "TV network 30", "IPTV"], ["vlan120", "Conference", "HOTSPOT"], ["port5", "Staff network", "CORPORATE"],
  ]);
  expect([nameOf(d, "vlan120"), nameOf(d, "port1"), nameOf(d, "vlan999")]).toEqual(["Conference", "Internet (port 1)", "Removed network"]);
  expect(lines(d).map((p) => p.portId)).toEqual(["port1"]);
  expect([address("10.20.0.0/22", 1), address("10.20.0.0/22", -2)]).toEqual(["10.20.0.1", "10.20.3.254"]);
});

it("adds networks the gateway accepts, on the shared port or on one of their own", () => {
  const d = plan();
  expect(freeSubnet(d)).toBe("10.10.50.0/24");
  expect(addNetwork(d, { kind: "GUEST", name: "Conference", on: "port3", vlan: 120, subnet: "10.20.0.0/22" })).toBe("vlan120");
  expect(addNetwork(d, { kind: "LAN", name: "Cameras", on: "port4", subnet: "10.10.60.0/24" })).toBe("port4");
  // A free port can carry VLANs too.
  expect(addNetwork(d, { kind: "TV", name: "Tower TVs", on: "port6", vlan: 31, subnet: "10.10.31.0/24" })).toBe("vlan31");
  expect(networksOf(d).map((n) => n.id)).toEqual(["port2", "vlan30", "vlan120", "port4", "port5", "vlan31"]);
  expect(d.ports[2].vlanIds).toEqual([30, 120]);
  expect(checkPlan(d as never)).toEqual([]);
});

it("follows a VLAN when its number changes, and says what uses a network", () => {
  const d = plan();
  addNetwork(d, { kind: "LAN", name: "Cameras", on: "port3", vlan: 60, subnet: "10.10.60.0/24" });
  d.rules.push({ name: "Office to cameras", from: "port5", to: "vlan60", protocol: "tcp", port: 554, action: "accept" });
  d.vpn = { port: 51821, subnet: "10.99.0.0/24", staff: [{ name: "Support", publicKey: "k", address: "10.99.0.2", access: ["vlan60"] }], sites: [] };
  expect(usedBy(d, "vlan60")).toEqual(["Policy “Office to cameras”", "VPN “Support”"]);
  rename(d, "vlan60", "vlan61");
  expect([d.rules[0].to, d.vpn.staff[0].access[0], usedBy(d, "vlan60")]).toEqual(["vlan61", "vlan61", []]);
});

it("moves a one-off port with its rules instead of making a second one", () => {
  const d = plan();
  d.rules.push({ from: "port5", to: "vlan30", protocol: "tcp", port: 443, action: "accept" });
  assign(d, d.ports[3], "CORPORATE");
  expect([d.ports[3].role, d.ports[4].role, d.rules[0].from]).toEqual(["CORPORATE", "SPARE", "port4"]);
  // A second internet port needs a fixed address and a health check on both.
  assign(d, d.ports[5], "WAN");
  expect(d.ports.filter((p) => p.uplink).length).toBe(2);
});

it("writes a policy's service the way people say it", () => {
  expect([{ protocol: "tcp", port: 443 }, { protocol: "udp", port: 5000, portEnd: 5010 }, { protocol: "any" }, { protocol: "tcp", port: 8123 }].map((v) => serviceText(v as never)))
    .toEqual(["HTTPS", "UDP 5000–5010", "Any service", "TCP 8123"]);
});

it("writes a VPN profile that reaches only the chosen networks", () => {
  const d = plan();
  d.vpn = { port: 51821, subnet: "10.99.0.0/24", staff: [{ name: "Support", publicKey: "pub", address: "10.99.0.2", access: ["port5"] }], sites: [] };
  const text = portableProfile(d, 0, { privateKey: "PRIV", gatewayKey: "GATE" }, "vpn.hotel.example");
  expect(text).toBe("[Interface]\nPrivateKey = PRIV\nAddress = 10.99.0.2/32\n\n[Peer]\nPublicKey = GATE\nEndpoint = vpn.hotel.example:51821\nAllowedIPs = 10.10.40.0/24\nPersistentKeepalive = 25\n");
});

it("reads the plan a new gateway starts with", () => {
  expect(networksOf(defaultPortsConfig() as never)).toEqual([]);
});

it("joins an unused port and lets it go when it gets another job", () => {
  const d = plan();
  expect(freePorts(d).map((p) => p.portId)).toEqual(["port4", "port6"]);
  d.ports[2].bond = { with: ["port4", "port6"], mode: "LACP" };
  expect(checkPlan(d as never)).toEqual([]);
  expect(freePorts(d)).toEqual([]);
  expect(joinedTo(d, "port4")?.portId).toBe("port3");
  assign(d, d.ports[3], "LAN");
  expect(d.ports[2].bond).toEqual({ with: ["port6"], mode: "LACP" });
  assign(d, d.ports[5], "MGMT");
  expect(d.ports[2].bond).toBeUndefined();
  expect(checkPlan(d as never)).toEqual([]);
});
it("keeps TV multicast pointing at the right networks", () => {
  const d = plan();
  d.multicast = { networks: ["vlan30"], from: "port1", channels: ["239.1.1.0/24"] };
  expect(checkPlan(d as never)).toEqual([]);
  expect(usedBy(d, "vlan30")).toEqual(["TV multicast"]);
  rename(d, "vlan30", "vlan31");
  expect(d.multicast.networks).toEqual(["vlan31"]);
});
