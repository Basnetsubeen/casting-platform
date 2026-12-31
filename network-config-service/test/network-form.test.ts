import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyPortsConfig } from "../src/apply.js";
import { rebuild, staleLinks } from "../src/bonds.js";
import { describeChanges } from "../src/describe.js";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { checkPlan } from "../src/plan.js";
import { sideOf } from "../src/routing.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

/** port3 carries VLAN 30 (TVs) and VLAN 100 (cameras). Ports 4 and 6 are unused. */
const plan = (change: (c: PortsConfig) => void = () => {}) => {
  const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
  for (const i of [3, 5]) c.ports[i] = { portId: "port" + (i + 1), interfaceName: "port" + (i + 1), role: "SPARE", mode: "ACCESS", vlanIds: [] };
  c.ports[2].vlanIds = [30, 100];
  c.ports[2].tags = [{ id: 30, subnet: "10.10.30.0/24" }, { id: 100, subnet: "10.10.100.0/24", service: "LAN", internet: true, name: "Cameras", pool: { start: "10.10.100.10", end: "10.10.100.99", lease: 86400 } }];
  change(c);
  return c;
};
const cameras = (c: PortsConfig) => c.ports[2].tags![1];
const file = (c: PortsConfig, name: string) => generateNetworkdFiles(c, zones).find((f) => f.filename === name)?.content;
const firewall = (c: PortsConfig) => generateNftablesRuleset(c, zones);

describe("the gateway address of a network", () => {
  const last = plan((c) => { cameras(c).gateway = "10.10.100.254"; c.ports[4].gateway = "10.10.40.9"; });
  it("is the first address until another is chosen", () => {
    expect(file(plan(), "20-vlan100.network")).toContain("Address=10.10.100.1/24");
    expect(checkPlan(last)).toEqual([]);
    expect(file(last, "20-vlan100.network")).toContain("Address=10.10.100.254/24");
    expect(file(last, "10-port5.network")).toContain("Address=10.10.40.9/24");
    expect(sideOf(last, "vlan100")!.address).toBe("10.10.100.254");
  });
  it.each([["outside the network", "10.10.99.1"], ["the network's own number", "10.10.100.0"], ["the broadcast address", "10.10.100.255"], ["inside the range given to devices", "10.10.100.50"]])("can't be %s", (_, gateway) => {
    expect(checkPlan(plan((c) => { cameras(c).gateway = gateway; })).join()).toMatch(/gateway address/);
  });
  it("can't be a guest network's address inside the range guests get by default", () => {
    expect(checkPlan(plan((c) => { delete c.ports[1].pool; c.ports[1].gateway = "10.10.20.77"; })).join()).toMatch(/gateway address/);
    expect(checkPlan(plan((c) => { delete c.ports[1].pool; c.ports[1].gateway = "10.10.20.254"; }))).toEqual([]);
  });
  it("can't be reserved for a device", () => {
    expect(checkPlan(plan((c) => { cameras(c).gateway = "10.10.100.254"; cameras(c).pool!.reserved = [{ name: "NVR", mac: "00:11:22:33:44:55", address: "10.10.100.254" }]; })).join()).toMatch(/Choose a fixed address/);
  });
  it("is used by line rules for traffic the gateway carries on itself", () => {
    const c = plan((v) => {
      v.ports[3] = { portId: "port4", interfaceName: "port4", role: "WAN", mode: "ACCESS", vlanIds: [], uplink: { target: "1.1.1.1", port: 443, weight: 1, tier: 2 } };
      v.ports[0].uplink = { target: "8.8.8.8", port: 443, weight: 1, tier: 1 };
      cameras(v).gateway = "10.10.100.254"; v.steering = [{ name: "Cloud", from: "vlan100", wan: "port4" }];
    });
    expect(firewall(c)).toContain("ip saddr 10.10.100.254 ct state new");
  });
  it("says so in the review", () => {
    expect(describeChanges(plan(), last).join("\n")).toContain("gateway address 10.10.100.254");
  });
});

it("names everything special about a new network in the review", () => {
  const before = plan((c) => { c.ports[2].tags!.pop(); c.ports[2].vlanIds = [30]; }), after = plan((c) => { Object.assign(cameras(c), { gateway: "10.10.100.254", ports: ["port6"], nat: false }); });
  expect(describeChanges(before, after)).toEqual(["Add private network Cameras (VLAN 100, 10.10.100.0/24). gateway address 10.10.100.254, also on port 6, NAT off, DHCP 10.10.100.10 – 10.10.100.99"]);
});
describe("one network on several sockets", () => {
  const shared = plan((c) => { cameras(c).ports = ["port4", "port6"]; c.ports[2].native = 30; });
  it("puts the sockets on one switch inside the device and keeps VLANs apart", () => {
    expect(checkPlan(shared)).toEqual([]);
    expect(file(shared, "15-sw3.netdev")).toContain("Kind=bridge");
    expect(file(shared, "15-sw3.netdev")).toMatch(/DefaultPVID=none\nVLANFiltering=yes\nSTP=yes/);
    expect(file(shared, "15-sw3.network")).toContain("VLAN=vlan30\nVLAN=vlan100");
    expect(file(shared, "10-port3.network")).toContain("Bridge=sw3");
    expect(file(shared, "10-port3.network")).toContain("[BridgeVLAN]\nVLAN=30\nPVID=30\nEgressUntagged=30\n\n[BridgeVLAN]\nVLAN=100\n");
    expect(file(shared, "10-port3.network")).not.toContain("VLAN=vlan");
    for (const p of ["port4", "port6"]) expect(file(shared, `10-${p}.network`)).toContain("Bridge=sw3\n\n[BridgeVLAN]\nVLAN=100\nPVID=100\nEgressUntagged=100\n");
    expect(firewall(shared)).toContain('iifname "sw3" oifname "sw3" accept');
  });
  it("works over joined ports", () => {
    const c = plan((v) => { v.ports[2].bond = { with: ["port4"], mode: "LACP" }; cameras(v).ports = ["port6"]; });
    expect(checkPlan(c)).toEqual([]);
    expect(file(c, "15-lag3.network")).toContain("Bridge=sw3");
    expect(file(c, "10-port4.network")).toContain("Bond=lag3");
  });
  it("leaves a port alone while nothing asks for it", () => {
    expect(generateNetworkdFiles(plan(), zones).some((f) => f.filename.includes("sw3"))).toBe(false);
    expect(firewall(plan())).not.toContain('"sw3"');
  });
  it.each<[string, (c: PortsConfig) => void]>([
    ["a socket in use", (c) => { cameras(c).ports = ["port5"]; }],
    ["a socket two networks ask for", (c) => { cameras(c).ports = ["port6"]; c.ports[2].tags![0].ports = ["port6"]; }],
    ["a socket that is joined", (c) => { c.ports[2].bond = { with: ["port6"], mode: "LACP" }; cameras(c).ports = ["port6"]; }],
    ["a VLAN the port doesn't have", (c) => { c.ports[2].native = 77; }],
    ["an ordinary port", (c) => { c.ports[4].native = 30; }],
  ])("refuses %s", (_, change) => { expect(checkPlan(plan(change))).not.toEqual([]); });
  it("makes the switch again whenever its sockets change, so no socket keeps an old network", () => {
    expect(staleLinks(plan(), shared)).toEqual(["vlan30", "vlan100"]);
    const fewer = plan((c) => { cameras(c).ports = ["port4"]; c.ports[2].native = 30; });
    expect(staleLinks(shared, fewer)).toEqual(["vlan30", "vlan100", "sw3"]);
    expect(rebuild(shared, fewer)).toEqual(["sw3"]);
    expect(staleLinks(shared, plan())).toEqual(["vlan30", "vlan100", "sw3"]);
    expect(staleLinks(shared, shared)).toEqual([]);
  });
  it("says so in the review", () => {
    const text = describeChanges(plan(), shared).join("\n");
    expect(text).toContain("also on ports 4 and 6");
    expect(text).toContain("devices on port 3 need no VLAN number");
  });
});

describe("a network's speed limit", () => {
  const slow = plan((c) => { cameras(c).limit = { downKbps: 50000, upKbps: 8000 }; });
  it("counts what goes to and from the internet, before open connections are waved through", () => {
    expect(checkPlan(slow)).toEqual([]);
    const text = firewall(slow), at = text.indexOf("chain forward");
    expect(text).toContain('iifname "vlan100" oifname { "port1" } limit rate over 1000 kbytes/second burst 256 kbytes drop comment "Speed limit";');
    expect(text).toContain('iifname { "port1" } oifname "vlan100" limit rate over 6250 kbytes/second burst 782 kbytes drop comment "Speed limit";');
    expect(text.indexOf("Speed limit", at)).toBeLessThan(text.indexOf("ct state established,related accept", at));
  });
  it("is the shared budget on guest networks", () => {
    expect(checkPlan(plan((c) => { c.ports[1].limit = { downKbps: 50000, upKbps: 8000 }; })).join()).toMatch(/speed budget/);
  });
  it("says so in the review", () => expect(describeChanges(plan(), slow).join("\n")).toContain("speed limit 50 / 8 Mbps"));
});

describe("known devices only", () => {
  const listed = plan((c) => { cameras(c).known = true; cameras(c).pool!.reserved = [{ name: "NVR", mac: "00:11:22:33:44:55", address: "10.10.100.20" }]; });
  it("stops every other device before it gets an address or reaches anything", () => {
    expect(checkPlan(listed)).toEqual([]);
    const text = firewall(listed), rule = 'iifname "vlan100" ether saddr != { 00:11:22:33:44:55 } drop comment "Known devices only";';
    for (const chain of ["chain input", "chain forward"]) {
      const at = text.indexOf(chain);
      expect(text.indexOf(rule, at)).toBeGreaterThan(at);
      expect(text.indexOf(rule, at)).toBeLessThan(text.indexOf("ct state established,related accept", at));
    }
  });
  it("needs a list, and guests have one of their own", () => {
    expect(checkPlan(plan((c) => { cameras(c).known = true; })).join()).toMatch(/Reserve an address/);
    expect(checkPlan(plan((c) => { c.ports[1].known = true; })).join()).toMatch(/Allowed devices/);
  });
  it("says so in the review", () => expect(describeChanges(plan(), listed).join("\n")).toContain("only known devices may connect"));
});

describe("static routes", () => {
  const far = (more: object = {}) => ({ portId: "vlan100", destination: "172.16.0.0/16", gateway: "10.10.100.2", metric: 100, ...more });
  const routed = (more?: object, change: (c: PortsConfig) => void = () => {}) => plan((c) => { c.routes = [far(more)]; change(c); });
  it("can go through a VLAN network", () => {
    expect(checkPlan(routed())).toEqual([]);
    expect(file(routed(), "20-vlan100.network")).toContain("[Route]\nDestination=172.16.0.0/16\nGateway=10.10.100.2\nMetric=100");
    expect(file(routed(), "10-port3.network")).not.toContain("172.16");
  });
  it("can be switched off and keep its settings", () => {
    const off = routed({ off: true, name: "Head office" });
    expect(checkPlan(off)).toEqual([]);
    expect(generateNetworkdFiles(off, zones).some((f) => f.content.includes("172.16"))).toBe(false);
    expect(describeChanges(routed({ name: "Head office" }), off).join("\n")).toMatch(/172\.16\.0\.0\/16.*switched off/);
  });
  it("never uses this device itself as the next router", () => {
    expect(checkPlan(routed({ gateway: "10.10.100.254" }, (c) => { cameras(c).gateway = "10.10.100.254"; })).join()).toMatch(/another host/);
    expect(checkPlan(routed({ gateway: "10.10.100.1" }, (c) => { cameras(c).gateway = "10.10.100.254"; }))).toEqual([]);
  });
  it("needs a network that is there and isn't for guests", () => {
    expect(checkPlan(routed({ portId: "vlan77" }))).not.toEqual([]);
    expect(checkPlan(plan((c) => { c.routes = [far({ portId: "port2", gateway: "10.10.20.2" })]; }))).not.toEqual([]);
  });
});
describe("more addresses of this device on one network", () => {
  const also = (list: string[], change: (c: PortsConfig) => void = () => {}) => plan((c) => { cameras(c).also = list; change(c); });
  it("answers on each, next to its gateway address", () => {
    const c = also(["10.10.100.254", "10.10.100.9"]);
    expect(checkPlan(c)).toEqual([]);
    // As single addresses they never become the one this device speaks from.
    expect(file(c, "20-vlan100.network")).toContain("\nAddress=10.10.100.1/24\nAddress=10.10.100.254/32\nAddress=10.10.100.9/32\n");
    expect(file(plan((v) => { v.ports[4].also = ["10.10.40.254"]; }), "10-port5.network")).toContain("\nAddress=10.10.40.254/32\n");
  });
  it.each([["outside the network", "10.10.99.1"], ["the network's own number", "10.10.100.0"], ["the broadcast address", "10.10.100.255"], ["inside the range given to devices", "10.10.100.50"], ["the gateway address", "10.10.100.1"]])("can't be %s", (_, ip) => {
    expect(checkPlan(also([ip])).join()).toMatch(/Cameras|10\.10\.100\.0\/24/);
  });
  it("is never a device's or a next router's address, or given twice", () => {
    expect(checkPlan(also(["10.10.100.254", "10.10.100.254"]))).not.toEqual([]);
    expect(checkPlan(also(["10.10.100.254"], (c) => { cameras(c).pool!.reserved = [{ name: "NVR", mac: "00:11:22:33:44:55", address: "10.10.100.254" }]; })).join()).toMatch(/fixed address/);
    expect(checkPlan(also(["10.10.100.254"], (c) => { c.routes = [{ portId: "vlan100", destination: "172.16.0.0/16", gateway: "10.10.100.254", metric: 1 }]; })).join()).toMatch(/another host/);
  });
  it("is never where a port forward, a one-to-one address or a DHCP relay leads", () => {
    const to = (ip: string, change: (c: PortsConfig) => void = () => {}) => checkPlan(also(["10.10.100.254"], (c) => { change(c); c.forwards = [{ name: "NVR", protocol: "tcp", port: 8443, to: ip, toPort: 443 }] as never; })).join();
    expect(to("10.10.100.20")).toBe("");
    for (const ip of ["10.10.100.1", "10.10.100.254", "10.10.100.0", "10.10.100.255"]) expect(to(ip)).toMatch(/another device/);
    // With the gateway somewhere else, the first address is an ordinary device.
    const moved = (c: PortsConfig) => { cameras(c).gateway = "10.10.100.9"; };
    expect(to("10.10.100.1", moved)).toBe("");
    expect(to("10.10.100.9", moved)).toMatch(/another device/);
    const relay = (ip: string) => checkPlan(plan((c) => { c.ports[4].also = ["10.10.40.254"]; Object.assign(c.ports[1], { dhcp: false, relay: [ip], pool: undefined }); })).join();
    expect(relay("10.10.40.254")).toMatch(/relay targets/);
  });
  it("isn't for guests, whose sign-in knows one gateway, or for containers", () => {
    expect(checkPlan(plan((c) => { c.ports[1].also = ["10.10.20.254"]; })).join()).toMatch(/guests/i);
    expect(checkPlan(plan((v) => v.ports.push({ portId: "port8", interfaceName: "port8", role: "VLAN_TRUNK", mode: "TRUNK", vlanIds: [200], tags: [{ id: 200, subnet: "10.10.200.0/24", service: "LAN", also: ["10.10.200.254"] }] }))).join()).toMatch(/Containers/);
  });
  it("says so in the review", () => {
    expect(describeChanges(plan(), also(["10.10.100.254"])).join("\n")).toContain("also answers on 10.10.100.254");
    expect(describeChanges(also(["10.10.100.254"]), plan()).join("\n")).toContain("answers on its gateway address only");
  });
});
describe("routes that block", () => {
  const block = (more: object = {}) => ({ block: true as const, destination: "10.0.0.0/8", metric: 200, ...more });
  const blocked = (more?: object) => plan((c) => { c.routes = [block(more)]; });
  it("drop what goes there, while closer networks stay reachable", () => {
    // The cameras' own 10.10.100.0/24 lies inside: the closest route wins.
    expect(checkPlan(blocked())).toEqual([]);
    expect(file(blocked(), "10-lo.network")).toBe("[Match]\nName=lo\n\n[Network]\nLinkLocalAddressing=no\nIPv6AcceptRA=no\n\n[Route]\nDestination=10.0.0.0/8\nType=blackhole\nMetric=200\n");
    for (const c of [plan(), blocked({ off: true })]) expect(generateNetworkdFiles(c, zones).some((f) => f.filename === "10-lo.network")).toBe(false);
  });
  it("never cut off a network that is connected here", () => {
    for (const destination of ["10.10.100.0/24", "10.10.100.64/26"]) expect(checkPlan(blocked({ destination })).join()).toMatch(/Route 1.*connected/);
    for (const destination of ["127.0.0.0/8", "224.0.0.0/8", "10.1.0.0/8", "0.0.0.0/0"]) expect(checkPlan(blocked({ destination })).join()).toMatch(/Route 1/);
  });
  it("have no router, and other routes need one", () => {
    expect(checkPlan(blocked({ gateway: "10.10.100.2" })).join()).toMatch(/Route 1.*router/);
    expect(checkPlan(blocked({ portId: "vlan100" })).join()).toMatch(/Route 1.*router/);
    expect(checkPlan(plan((c) => { c.routes = [{ destination: "172.16.0.0/16", metric: 1 }]; })).join()).toMatch(/Route 1.*network/);
  });
  it("can wait behind a link to the same place", () => {
    const both = plan((c) => { c.routes = [{ portId: "vlan100", destination: "172.16.0.0/16", gateway: "10.10.100.2", metric: 100 }, block({ destination: "172.16.0.0/16" })]; });
    expect(checkPlan(both)).toEqual([]);
    both.routes![1].metric = 100; expect(checkPlan(both)).not.toEqual([]);
  });
  it("say so in the review", () => expect(describeChanges(plan(), blocked()).join("\n")).toMatch(/10\.0\.0\.0\/8.*blocked/));
  it("go away at once when they are taken out, which networkd alone doesn't do", async () => {
    const dir = await mkdtemp(join(tmpdir(), "block-")), ran: string[] = [], paths = { networkdDir: dir, nftablesConfPath: join(dir, "nft"), portsConfigPath: join(dir, "ports.json") };
    const apply = async (c: PortsConfig) => { ran.length = 0; await applyPortsConfig(c, zones, { run: async (cmd, args) => { ran.push([cmd, ...args].join(" ")); return { stdout: "", stderr: "" }; } }, paths); return ran.filter((l) => /^(ip|networkctl) /.test(l)); };
    try {
      expect(await apply(blocked())).toEqual(["networkctl reload"]);
      expect(await apply(blocked())).toEqual(["networkctl reload"]);
      expect(await apply(blocked({ destination: "172.16.0.0/12" }))).toEqual(["ip -4 route flush type blackhole proto static", "networkctl reload"]);
      expect(await apply(plan())).toEqual(["ip -4 route flush type blackhole proto static", "networkctl reload"]);
      expect(await apply(plan())).toEqual(["networkctl reload"]);
    } finally { await rm(dir, { recursive: true }); }
  });
});
it("keeps container networks on their first address, which containers are told to use", () => {
  const c = plan((v) => v.ports.push({ portId: "port8", interfaceName: "port8", role: "VLAN_TRUNK", mode: "TRUNK", vlanIds: [200], tags: [{ id: 200, subnet: "10.10.200.0/24", service: "LAN", gateway: "10.10.200.254" }] }));
  expect(checkPlan(c).join()).toMatch(/Containers/);
});
