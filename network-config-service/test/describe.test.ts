import { describe, expect, it } from "vitest";
import { describeChanges } from "../src/describe.js";
import type { PortsConfig } from "../src/types.js";

const base = (): PortsConfig => ({
  version: 2,
  ports: [
    { portId: "port1", interfaceName: "port1", role: "WAN", mode: "ACCESS", vlanIds: [] },
    { portId: "port2", interfaceName: "port2", role: "HOTSPOT", mode: "ACCESS", vlanIds: [], subnet: "10.10.20.0/24", internet: true },
    { portId: "port3", interfaceName: "port3", role: "VLAN_TRUNK", mode: "TRUNK", vlanIds: [30], tags: [{ id: 30, subnet: "10.10.30.0/24" }] },
    { portId: "port4", interfaceName: "port4", role: "SPARE", mode: "ACCESS", vlanIds: [] },
    { portId: "port5", interfaceName: "port5", role: "CORPORATE", mode: "ACCESS", vlanIds: [], subnet: "10.10.40.0/24", internet: true },
  ],
});
const after = (change: (d: PortsConfig) => void, from = base()) => { const next = structuredClone(from); change(next); return describeChanges(from, next); };
const pool = { start: "10.60.0.50", end: "10.60.1.200", lease: 3600 };

describe("what the review says", () => {
  it("says nothing when nothing changed", () => expect(after(() => {})).toEqual([]));
  it("names networks that are added, removed and changed", () => {
    expect(after((d) => { d.ports[2].tags!.push({ id: 120, subnet: "10.60.0.0/23", name: "Conference", service: "GUEST", internet: true, pool }); d.ports[2].vlanIds.push(120); }))
      .toEqual(["Add guest network Conference (VLAN 120, 10.60.0.0/23). DHCP 10.60.0.50 – 10.60.1.200"]);
    expect(after((d) => { d.ports[2].tags = []; d.ports[2].vlanIds = []; })).toEqual(["Remove TV network 30 (VLAN 30, 10.10.30.0/24)"]);
    expect(after((d) => { d.ports[1].subnet = "10.20.0.0/22"; d.ports[1].name = "Guest rooms"; d.ports[4].internet = false; }))
      .toEqual(["Change Guest rooms: name was Guest Wi-Fi, network 10.10.20.0/24 → 10.20.0.0/22", "Change Staff network: internet off"]);
  });
  it("spells out DHCP, speed and sign-in exceptions", () => {
    expect(after((d) => { d.ports[2].tags![0].pool = { start: "10.10.30.10", end: "10.10.30.250", lease: 86400, options: [{ code: 43, value: "x" }], reserved: [{ name: "TV", mac: "02:00:00:00:00:01", address: "10.10.30.20" }] };
      d.ports[1].qos = { downKbps: 100000, upKbps: 20000, priorityKbps: 25000 }; d.ports[1].preAuthSites = ["pay.example.com"]; }))
      .toEqual(["Change Guest Wi-Fi: speed budget 100 / 20 Mbps, open before sign-in: pay.example.com", "Change TV network 30: DHCP 10.10.30.10 – 10.10.30.250, 1 DHCP option, 1 reserved address"]);
    const from = base(); from.ports[1].pool = { start: "10.10.20.10", end: "10.10.20.200", lease: 3600 }; from.ports[1].qos = { downKbps: 1000, upKbps: 1000, priorityKbps: 1 };
    expect(after((d) => { d.ports[1].pool!.lease = 7200; delete d.ports[1].qos; }, from)).toEqual(["Change Guest Wi-Fi: DHCP settings, no speed budget"]);
  });
  it("describes ports and internet lines", () => {
    expect(after((d) => { Object.assign(d.ports[3], { role: "WAN", staticWan: { address: "192.0.2.2/30", gateway: "192.0.2.1", dns: ["9.9.9.9"] }, uplink: { target: "192.0.2.1", port: 53, weight: 1, tier: 2 } }); }))
      .toEqual(["Port 4 becomes an internet line. Address 192.0.2.2/30, priority 2"]);
    expect(after((d) => { d.ports[3].role = "MGMT"; })).toEqual(["Port 4 becomes the management port"]);
    expect(after((d) => { d.ports[0].name = "Fibre"; })).toEqual(["Change Fibre (port 1): name was Internet"]);
  });
  it("lists policies, forwards and the rest by name, and warns about open ones", () => {
    const rule = { name: "Office web", from: "port5", to: "port1", protocol: "tcp" as const, port: 443, action: "drop" as const };
    expect(after((d) => { d.rules = [rule]; })).toEqual(["Add policy “Office web”: block Staff network → internet, TCP 443"]);
    const from = base(); from.rules = [rule, { ...rule, name: undefined, port: undefined, protocol: "any" }];
    expect(after((d) => { d.rules!.reverse(); }, from)).toEqual(["Change the order of policies"]);
    expect(after((d) => { d.rules![0].off = true; d.rules!.pop(); }, from)).toEqual(["Change policy “Office web”: off", "Remove policy 2"]);
    const f = { name: "Cameras", protocol: "tcp" as const, port: 8443, to: "10.10.40.50", toPort: 443 };
    expect(after((d) => { d.forwards = [f, { ...f, name: "Doors", port: 8444, sources: ["192.0.2.0/24"] }]; }))
      .toEqual(["Add port forward “Cameras”: allow first line all local addresses TCP 8443 → 10.10.40.50:443, open to the whole internet", "Add port forward “Doors”: allow first line all local addresses TCP 8444 → 10.10.40.50:443, only from 192.0.2.0/24"]);
    expect(after((d) => { d.routes = [{ portId: "port5", destination: "10.99.0.0/24", gateway: "10.10.40.2", metric: 100 }]; d.nat = [{ name: "Office", from: "port5", wan: "port1", address: "192.0.2.9" }]; d.addressLists = [{ name: "Cards", entries: ["192.0.2.1"] }]; d.steering = [{ name: "TV out", from: "vlan30", wan: "port1", only: true }]; }))
      .toEqual(["Add route 10.99.0.0/24 through 10.10.40.2", "Add address list “Cards”: 192.0.2.1", "Add source address “Office”: Staff network leaves as 192.0.2.9", "Add line rule “TV out”: TV network 30 uses Internet (port 1) only"]);
  });
  it("never puts a key in the review", () => {
    const vpn = { port: 51821, subnet: "10.99.0.0/24", staff: [{ name: "Night manager", publicKey: "SECRETKEY", address: "10.99.0.2", access: ["port5"] }], sites: [] };
    expect(after((d) => { d.vpn = vpn; })).toEqual(["Turn the VPN on (port 51821)", "Add VPN profile “Night manager”: reaches Staff network"]);
    const from = base(); from.vpn = vpn;
    expect(after((d) => { delete d.vpn; }, from)).toEqual(["Turn the VPN off and remove every profile"]);
    expect(after((d) => { d.vpn!.staff[0].publicKey = "OTHER"; }, from)).toEqual(["Change VPN profile “Night manager”: new key"]);
    expect(after((d) => { d.guestDns = { servers: ["9.9.9.9"], names: [{ name: "tv.hotel", address: "10.10.30.2" }] }; })).toEqual(["Guest name servers: 9.9.9.9", "Add hotel name tv.hotel → 10.10.30.2"]);
  });
});
