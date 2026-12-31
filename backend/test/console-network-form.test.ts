import { expect, it } from "vitest";
import { addNetwork, freePorts, gatewayOf, moveNetwork, networksOf, removeNetwork, reserve, routeRows, setNative, setSockets, setSubnet, setVlan, settingsOf, usedBy, type Plan } from "../../cms/app/lib/gateway.js";
import { checkPlan } from "../../network-config-service/src/plan.js";

const plan = (): Plan => ({
  version: 2, routes: [], rules: [],
  ports: [
    { portId: "port1", interfaceName: "port1", role: "WAN", mode: "ACCESS", vlanIds: [], staticWan: { address: "198.51.100.2/24", gateway: "198.51.100.1", dns: ["198.51.100.1"] } },
    { portId: "port2", interfaceName: "port2", role: "HOTSPOT", mode: "ACCESS", vlanIds: [], subnet: "10.10.20.0/24", internet: true },
    { portId: "port3", interfaceName: "port3", role: "VLAN_TRUNK", mode: "TRUNK", vlanIds: [30], tags: [{ id: 30, subnet: "10.10.30.0/24" }] },
    { portId: "port4", interfaceName: "port4", role: "SPARE", mode: "ACCESS", vlanIds: [] },
    { portId: "port5", interfaceName: "port5", role: "CORPORATE", mode: "ACCESS", vlanIds: [], subnet: "10.10.40.0/24", internet: true },
    { portId: "port6", interfaceName: "port6", role: "SPARE", mode: "ACCESS", vlanIds: [] },
  ],
});
const ok = (d: Plan) => expect(checkPlan(d as never)).toEqual([]);
const net = (d: Plan, id: string) => networksOf(d).find((n) => n.id === id)!;

it("moves a network to another port or VLAN with everything set on it", () => {
  const d = plan();
  addNetwork(d, { kind: "LAN", name: "Cameras", on: "port4", subnet: "10.10.60.0/24" });
  Object.assign(settingsOf(d, "port4")!, { gateway: "10.10.60.254", limit: { downKbps: 50000, upKbps: 5000 }, nat: false });
  d.rules.push({ from: "port5", to: "port4", protocol: "any", action: "accept" });
  expect(moveNetwork(d, "port4", { on: "port3", vlan: 60 })).toBe("vlan60");
  expect(net(d, "vlan60")).toMatchObject({ name: "Cameras", role: "LAN", subnet: "10.10.60.0/24", settings: { gateway: "10.10.60.254", limit: { downKbps: 50000 }, nat: false } });
  expect(d.rules[0].to).toBe("vlan60");
  expect(freePorts(d).map((p) => p.portId)).toEqual(["port4", "port6"]);
  ok(d);
  expect(moveNetwork(d, "vlan60", { on: "port6" })).toBe("port6");
  expect(net(d, "port6").settings.gateway).toBe("10.10.60.254"); ok(d);
});
it("changes what a network is for, without leftovers the gateway would refuse", () => {
  const d = plan(), id = addNetwork(d, { kind: "LAN", name: "", on: "port3", vlan: 60, subnet: "10.10.60.0/24" });
  Object.assign(settingsOf(d, id)!, { access: true, limit: { downKbps: 50000, upKbps: 5000 } });
  reserve(d, id, { name: "NVR", mac: "00:11:22:33:44:55", address: "10.10.60.20" }); settingsOf(d, id)!.known = true; ok(d);
  moveNetwork(d, id, { kind: "GUEST" });
  expect(net(d, id)).toMatchObject({ role: "HOTSPOT", internet: true }); ok(d);
  settingsOf(d, id)!.signIn = false;
  moveNetwork(d, id, { kind: "TV" });
  expect(net(d, id)).toMatchObject({ role: "IPTV", internet: false }); expect(settingsOf(d, id)!.signIn).toBeUndefined(); ok(d);
  const inside = moveNetwork(d, id, { kind: "APPS" });
  expect([inside, net(d, inside).portId]).toEqual(["vlan4000", "port8"]); ok(d);
  expect(moveNetwork(d, inside, { kind: "LAN", on: "port4" })).toBe("port4"); ok(d);
  expect(d.ports.some((p) => p.portId === "port8")).toBe(false);
});
it("keeps the range and the gateway address inside the network while it is typed", () => {
  const d = plan(), id = addNetwork(d, { kind: "LAN", name: "Cameras", on: "port3", vlan: 60, subnet: "10.10.60.0/24" });
  Object.assign(settingsOf(d, id)!, { gateway: "10.10.60.254" }); settingsOf(d, id)!.pool!.lease = 3600;
  for (const typed of ["10.20.", "10.20.0.0", "10.20.0.0/", "10.20.0.0/2", "10.20.0.0/22"]) setSubnet(d, id, typed);
  expect(settingsOf(d, id)).toMatchObject({ subnet: "10.20.0.0/22", pool: { start: "10.20.0.10", end: "10.20.3.250", lease: 3600 } });
  expect(gatewayOf(net(d, id))).toBe("10.20.0.1"); ok(d);
  // A range someone chose stays while it still fits.
  settingsOf(d, id)!.pool!.end = "10.20.1.200"; setSubnet(d, id, "10.20.0.0/21"); expect(settingsOf(d, id)!.pool!.end).toBe("10.20.1.200");
});
it("puts one network on several ports, and gives them back", () => {
  const d = plan(), id = addNetwork(d, { kind: "LAN", name: "Offices", on: "port4", subnet: "10.10.60.0/24" });
  // A port of its own becomes a shared one. Its devices still need no VLAN number.
  const now = setSockets(d, id, ["port6"]);
  expect([now, d.ports[3].native, settingsOf(d, now)]).toMatchObject(["vlan100", 100, { ports: ["port6"], name: "Offices" }]);
  expect(freePorts(d)).toEqual([]); ok(d);
  setVlan(d, now, 110); expect(d.ports[3].native).toBe(110); ok(d);
  setNative(d, "vlan110", false); expect(d.ports[3].native).toBeUndefined();
  setSockets(d, "vlan110", []); expect(freePorts(d).map((p) => p.portId)).toEqual(["port6"]); ok(d);
  setNative(d, "vlan110", true); removeNetwork(d, "vlan110"); expect(d.ports[3]).toEqual({ portId: "port4", interfaceName: "port4", role: "SPARE", mode: "ACCESS", vlanIds: [] });
});
it("remembers a device's address, also where the range was automatic", () => {
  const d = plan();
  reserve(d, "port2", { name: "Lobby printer", mac: "AA-BB-CC-00-00-01", address: "10.10.20.31" });
  expect(settingsOf(d, "port2")!.pool!.reserved).toEqual([{ name: "Lobby printer", mac: "aa:bb:cc:00:00:01", address: "10.10.20.31" }]);
  expect(settingsOf(d, "port2")!.pool!.lease).toBe(14400);
  reserve(d, "port2", { name: "Printer", mac: "aa:bb:cc:00:00:01", address: "10.10.20.32" });
  expect(settingsOf(d, "port2")!.pool!.reserved).toHaveLength(1); ok(d);
});
it("shows every route: the hotel's networks, the internet, static ones, links and learned ones", () => {
  const live = plan();
  live.routes = [{ portId: "port5", destination: "172.16.0.0/16", gateway: "10.10.40.254", metric: 100 }, { portId: "port5", destination: "172.17.0.0/16", gateway: "10.10.40.254", metric: 100, off: true }];
  live.tunnels = [{ id: 1, name: "Head office", key: "k", networks: ["10.90.0.0/16"], access: [] }];
  live.vpn = { port: 51821, subnet: "10.99.0.0/24", staff: [], sites: [{ name: "Sister hotel", publicKey: "k", networks: ["10.80.0.0/16"], access: [] }] };
  const d = structuredClone(live); d.routes.push({ portId: "vlan30", destination: "172.30.0.0/16", gateway: "10.10.30.2", metric: 10, name: "Headend" });
  const has = (destination: string, port: string, kind: string, gateway: string | null = null, up = true) => ({ destination, port, gateway, metric: 0, kind, up });
  const rows = routeRows(d, live, [has("default", "port1", "static", "198.51.100.1"), has("198.51.100.0/24", "port1", "kernel"), has("10.10.20.0/24", "port2", "kernel"), has("10.10.40.0/24", "port5", "kernel", null, false),
    has("172.16.0.0/16", "port5", "static", "10.10.40.254"), has("10.90.0.0/16", "ipsec1", "static"), has("172.20.0.0/16", "port5", "bgp", "10.10.40.254"), has("10.254.254.0/24", "port6", "kernel")]);
  const seen = rows.map((r) => [r.to, r.kind, r.name, r.state]);
  expect(seen).toEqual([
    ["0.0.0.0/0", "internet", "Internet (port 1)", "used"], ["198.51.100.0/24", "internet", "Internet (port 1)", "used"],
    ["10.10.20.0/24", "network", "Guest Wi-Fi", "used"], ["10.10.30.0/24", "network", "TV network 30", "idle"], ["10.10.40.0/24", "network", "Staff network", "idle"],
    ["172.16.0.0/16", "static", "Route 1", "used"], ["172.17.0.0/16", "static", "Route 2", "off"], ["172.30.0.0/16", "static", "Headend", "draft"],
    ["10.99.0.0/24", "vpn", "Staff VPN", "idle"], ["10.80.0.0/16", "vpn", "Sister hotel", "idle"], ["10.90.0.0/16", "vpn", "Head office", "used"],
    ["172.20.0.0/16", "learned", "BGP", "used"], ["10.254.254.0/24", "device", "Port 6", "used"]]);
  expect(rows.find((r) => r.name === "Headend")).toMatchObject({ via: "10.10.30.2", at: 2, metric: 10 });
  // A route that blocks has no router and no port. It counts as in use once the gateway drops what goes there.
  live.routes = [{ block: true, destination: "10.0.0.0/8", metric: 200, name: "Private addresses" }, { block: true, destination: "172.16.0.0/12", metric: 200 }];
  expect(routeRows(live, live, [has("10.0.0.0/8", "", "static")]).filter((r) => r.kind === "static")).toEqual([
    { to: "10.0.0.0/8", port: "", kind: "static", name: "Private addresses", via: null, metric: 200, at: 0, block: true, state: "used" },
    { to: "172.16.0.0/12", port: "", kind: "static", name: "Route 2", via: null, metric: 200, at: 1, block: true, state: "idle" }]);
  live.routes = [];
  // Without an answer from the gateway nothing is said to be working.
  expect(routeRows(live, live, null).filter((r) => r.state !== "off").every((r) => r.state === "unknown")).toBe(true);
  expect(usedBy(d, "vlan30")).toEqual(["Route 172.30.0.0/16"]);
});
it("keeps more addresses of this device while they fit, and not for guests", () => {
  const d = plan(), id = addNetwork(d, { kind: "LAN", name: "Office", on: "port4", subnet: "10.20.0.0/24" });
  settingsOf(d, id)!.also = ["10.20.0.254", "10.20.0.3"]; ok(d);
  setSubnet(d, id, "10.20.0.0/25"); expect(settingsOf(d, id)!.also).toEqual(["10.20.0.3"]);
  setSubnet(d, id, "10.30.0.0/24"); expect(settingsOf(d, id)!.also).toBeUndefined();
  settingsOf(d, id)!.also = ["10.30.0.3"]; expect(settingsOf(d, moveNetwork(d, id, { kind: "TV" }))!.also).toEqual(["10.30.0.3"]);
  expect(settingsOf(d, moveNetwork(d, id, { kind: "GUEST" }))!.also).toBeUndefined();
});
