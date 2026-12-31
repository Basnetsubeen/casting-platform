import { expect, it } from "vitest";
import { addNetwork, addUsb, removeUsb, address, allowRefused, assign, decide, fourOnly, setSix, remotes, usedBy, freePorts, freeSubnet, joinedTo, limitRule, lineNow, lines, networksOf, nameOf, portableProfile, reach, readReserved, rename, SERVICE_GROUPS, serviceText, setReach, setLine, settingsOf, setVlan, toGuest, usedBy, type Plan } from "../../cms/app/lib/gateway.js";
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
  // A larger or a smaller network that covers part of it counts too.
  d.ports[1].subnet = "10.10.48.0/21"; expect(freeSubnet(d)).toBe("10.10.20.0/24");
  d.ports[1].subnet = "10.10.20.128/25"; expect(freeSubnet(d)).toBe("10.10.50.0/24");
  d.ports[1].subnet = "10.10.20.0/24";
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
  // A second internet port needs a health check on both, and starts as a backup.
  assign(d, d.ports[5], "WAN");
  expect(d.ports.filter((p) => p.uplink).map((p) => p.uplink!.tier)).toEqual([1, 2]);
});

it("makes a second line a valid backup without asking for anything, and dials one with PPPoE", () => {
  const d = plan();
  assign(d, d.ports[3], "WAN");
  expect(checkPlan(d as never)).toEqual([]);
  setLine(d.ports[3], "pppoe");
  expect(d.ports[3].interfaceName).toBe("pppoe4");
  expect(checkPlan(d as never)).not.toEqual([]);
  Object.assign(d.ports[3].pppoe!, { user: "hotel@isp.example", key: "a".repeat(32) });
  expect(checkPlan(d as never)).toEqual([]);
  // The staff network moves onto its port, and the line keeps its own interface.
  assign(d, d.ports[3], "CORPORATE");
  setLine(d.ports.find((p) => p.pppoe)!, "static");
  expect(d.ports.find((p) => p.staticWan)!.interfaceName).toBe("port5");
});

it("says what a line has now, or why it has nothing", () => {
  const p = { ...plan().ports[0] }, now = (v: object) => lineNow(p, [{ id: "port1", address: null, router: null, clash: null, trouble: null, ...v }]);
  expect(now({ address: "203.0.113.9" })).toEqual({ text: "203.0.113.9" });
  expect(now({ trouble: "password" }).problem).toContain("refused");
  expect(now({ address: "10.10.20.9", clash: "port2" }).problem).toContain("same addresses");
  expect(lineNow(p, undefined)).toEqual({ text: "Automatic" });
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

it("lets one network open connections to another with a tick, and takes that back", () => {
  const d = plan();
  expect(reach(d, "port5", "vlan30")).toBe("no");
  setReach(d, "port5", "vlan30", true);
  expect(d.rules).toEqual([{ name: "Staff network to TV network 30", from: "port5", to: "vlan30", protocol: "any", action: "accept" }]);
  expect([reach(d, "port5", "vlan30"), reach(d, "vlan30", "port5")]).toEqual(["yes", "no"]);
  expect(checkPlan(d as never)).toEqual([]);
  setReach(d, "port5", "vlan30", false);
  expect(d.rules).toEqual([]);
  // Policies someone wrote for one service stay, and the tick says so.
  d.rules.push({ from: "port5", to: "vlan30", protocol: "tcp", port: 443, action: "accept" });
  expect(reach(d, "port5", "vlan30")).toBe("some");
  setReach(d, "port5", "vlan30", true); setReach(d, "port5", "vlan30", false);
  expect(d.rules).toEqual([{ from: "port5", to: "vlan30", protocol: "tcp", port: 443, action: "accept" }]);
  // It also wins from an older policy that blocks everything.
  d.rules = [{ from: "port5", to: "vlan30", protocol: "any", action: "drop" }];
  setReach(d, "port5", "vlan30", true);
  expect(reach(d, "port5", "vlan30")).toBe("yes");
});

it("takes a tick back even when a zone gave the access", () => {
  const d = plan();
  d.zones = [{ name: "Hotel", networks: ["port5", "vlan30"] }];
  d.rules = [{ name: "Together", from: "zone:Hotel", to: "zone:Hotel", protocol: "any", action: "accept" }];
  expect([reach(d, "port5", "vlan30"), usedBy(d, "vlan30"), nameOf(d, "zone:Hotel")]).toEqual(["yes", ["Zone “Hotel”"], "Hotel"]);
  setReach(d, "port5", "vlan30", false);
  expect([reach(d, "port5", "vlan30"), reach(d, "vlan30", "port5")]).toEqual(["no", "yes"]);
  expect(checkPlan(d as never)).toEqual([]);
  setReach(d, "port5", "vlan30", true);
  expect(reach(d, "port5", "vlan30")).toBe("yes");
  // A zone follows a network that gets another number.
  setVlan(d, "vlan30", 31);
  expect(d.zones[0].networks).toEqual(["port5", "vlan31"]);
});

it("drafts the smallest policy for a connection that was refused, and uses its lists again", () => {
  const d = plan();
  expect(allowRefused(d, { from: "10.10.40.9", to: "10.10.30.7", service: "tcp/554" })).toBe(0);
  expect(allowRefused(d, { from: "10.10.40.9", to: "10.10.30.7", service: "udp/5004" })).toBe(1);
  expect(d.rules[0]).toEqual({ name: "10.10.40.9 to 10.10.30.7 (RTSP)", from: "port5", to: "vlan30", sourceList: "Device-10-10-40-9", destinationList: "Device-10-10-30-7", protocol: "tcp", port: 554, action: "accept" });
  expect(d.addressLists).toEqual([{ name: "Device-10-10-40-9", entries: ["10.10.40.9"] }, { name: "Device-10-10-30-7", entries: ["10.10.30.7"] }]);
  expect(checkPlan(d as never)).toEqual([]);
  // It has to come before the policy that blocks it, and a network that is gone can't be allowed.
  d.rules.unshift({ from: "port5", to: "vlan30", protocol: "any", action: "drop" });
  expect(allowRefused(d, { from: "10.10.40.8", to: "10.10.30.7", service: "tcp/80" })).toBe(0);
  expect(allowRefused(d, { from: "10.99.0.8", to: "10.10.30.7", service: "tcp/80" })).toBeNull();
});

it("adds backup internet over USB after every other line, and takes it away again", () => {
  const d = plan();
  addUsb(d);
  expect(checkPlan(d as never)).toEqual([]);
  expect(lines(d).map((p) => [nameOf(d, p.portId), p.uplink!.tier])).toEqual([["Internet (port 1)", 1], ["Backup over USB", 2]]);
  expect(lineNow(d.ports[6], [{ id: "port7", address: null, router: null, clash: null, trouble: null }]).problem).toContain("USB tethering");
  removeUsb(d);
  expect(d).toEqual(plan());
  assign(d, d.ports[3], "WAN"); addUsb(d);
  expect(lines(d).map((p) => p.uplink!.tier)).toEqual([1, 2, 3]);
});
it("offers service groups the gateway accepts", () => {
  const d = plan();
  d.services = structuredClone(SERVICE_GROUPS);
  expect(checkPlan(d as never)).toEqual([]);
});

it("turns a private network into a guest network with a sign-in page", () => {
  const d = plan();
  addNetwork(d, { kind: "LAN", name: "Offices", on: "port3", vlan: 50, subnet: "10.10.50.0/24" });
  addNetwork(d, { kind: "LAN", name: "Pool bar", on: "port4", subnet: "10.10.60.0/24" });
  Object.assign(settingsOf(d, "vlan50")!, { access: true, signIn: false, pool: { start: "10.10.50.20", end: "10.10.50.90", lease: 3600, dns: ["10.10.40.5"] } });
  for (const id of ["vlan50", "port4"]) toGuest(d, id);
  expect(networksOf(d).filter((n) => ["vlan50", "port4"].includes(n.id)).map((n) => [n.name, n.role, n.settings.signIn, n.settings.access, n.internet])).toEqual([["Offices", "HOTSPOT", undefined, undefined, true], ["Pool bar", "HOTSPOT", undefined, undefined, true]]);
  expect(checkPlan(d as never)).toEqual([]);
});

it("reads reserved addresses from a pasted list and says which lines it can't use", () => {
  expect(readReserved("name,mac,address\nFront printer, 00-11-22-33-44-55, 10.10.40.20\nPhone\tAA:BB:CC:DD:EE:01\t10.10.40.21\n\n10.10.40.22;aabb.ccdd.ee02;Lobby tablet\nbroken line")).toEqual({
    list: [{ name: "Front printer", mac: "00:11:22:33:44:55", address: "10.10.40.20" }, { name: "Phone", mac: "aa:bb:cc:dd:ee:01", address: "10.10.40.21" }, { name: "Lobby tablet", mac: "aa:bb:cc:dd:ee:02", address: "10.10.40.22" }],
    bad: ["broken line"],
  });
});

it("limits a wide policy to the services it was used for, in the same place", () => {
  const d = plan(), wide = { name: "Everything from the front office", from: "vlan30", to: "port4", protocol: "any" as const, action: "accept" as const }, last = { ...wide, name: "Last", action: "drop" as const };
  d.rules = [{ ...wide }, last];
  limitRule(d, 0, [{ protocol: "tcp", port: 443 }, { protocol: "udp", port: 5353 }]);
  expect(d.rules).toEqual([
    { name: "Everything from the front office (HTTPS)", from: "vlan30", to: "port4", action: "accept", protocol: "tcp", port: 443 },
    { name: "Everything from the front off (UDP 5353)", from: "vlan30", to: "port4", action: "accept", protocol: "udp", port: 5353 }, last]);
  expect(d.rules.every((r) => (r.name ?? "").length <= 40)).toBe(true);
});

it("names a VPN in a policy, gives its people the way there, and follows a new name", () => {
  const d = plan(), KEY = "A".repeat(42) + "A=", KEY2 = "B".repeat(42) + "A=";
  addNetwork(d, { kind: "LAN", name: "Cameras", on: "port4", subnet: "10.10.60.0/24" });
  d.vpn = { port: 51821, subnet: "10.99.0.0/24", staff: [{ name: "Engineer", publicKey: KEY, address: "10.99.0.2", access: ["port5"] }], sites: [{ name: "Sister hotel", publicKey: KEY2, networks: ["172.20.0.0/24"], access: ["port5"] }] };
  d.rules.push({ name: "Repairs", from: "vpn:Engineer", to: "port4", protocol: "tcp", port: 22, action: "accept" });
  expect(checkPlan(d as never)).toEqual([]);
  expect(remotes(d).map((r) => r.id)).toEqual(["vpn", "vpn:Engineer", "vpn:Sister hotel"]);
  expect(portableProfile(d, 0, { privateKey: "p", gatewayKey: "g" }, "vpn.example.com")).toContain("AllowedIPs = 10.10.40.0/24, 10.10.60.0/24");
  const ask = (from: string, to: string, port: number) => decide(d, from, to, { protocol: "tcp", port }).allow;
  expect([ask("vpn:Engineer", "port4", 22), ask("vpn:Engineer", "port4", 80), ask("vpn:Engineer", "port5", 80)]).toEqual([true, false, true]);
  // Staff outside only call in. A linked hotel is open both ways.
  expect([ask("port5", "vpn:Engineer", 80), ask("port5", "vpn:Sister hotel", 80)]).toEqual([false, true]);
  rename(d, "vpn:Engineer", "vpn:Repairs desk"); d.vpn.staff[0].name = "Repairs desk";
  expect(usedBy(d, "vpn:Repairs desk")).toEqual(["Policy “Repairs”"]);
  expect(nameOf(d, d.rules[0].from)).toBe("Repairs desk");
  // Everyone outside is one side too.
  d.rules[0].from = "vpn";
  expect(ask("vpn:Repairs desk", "port4", 22)).toBe(true);
  expect(checkPlan(d as never)).toEqual([]);
});

it("gives each network with IPv6 the lowest free place, and keeps the others where they are", () => {
  const d = plan(); for (const id of ["port2", "port5", "vlan30"]) setSix(d, id, true, "port1");
  setSix(d, "port5", false, "port1"); setSix(d, "vlan30", true, "port1"); setSix(d, "vlan40", true, "port1");
  expect(d.ipv6).toEqual({ wan: "port1", networks: [{ network: "port2", id: 0 }, { network: "vlan30", id: 2 }, { network: "vlan40", id: 1 }] });
  expect([usedBy(d, "vlan30"), usedBy(d, "port1")]).toEqual([["IPv6"], ["IPv6"]]);
  for (const id of ["port2", "vlan30", "vlan40"]) setSix(d, id, false, "port1");
  expect(d.ipv6).toBeUndefined();
});
it("names the policies that would miss IPv6", () => {
  const d = plan();
  Object.assign(d, { zones: [{ name: "Staff", networks: ["port5"] }], addressLists: [{ name: "Four", entries: ["203.0.113.9"] }, { name: "Both", entries: ["203.0.113.9"], six: ["2001:db8::9"] }],
    rules: [["zone:Staff", "Four"], ["port5", "Both"], ["port2", "Four"]].map(([from, destinationList], i) => ({ name: "P" + i, from, to: "port1", protocol: "any", destinationList, action: "drop" })) });
  expect(fourOnly(d)).toEqual([]);
  setSix(d, "port5", true, "port1");
  expect(fourOnly(d)).toEqual(["P0"]);
  expect(checkPlan(d as never)).toEqual([]);
});
