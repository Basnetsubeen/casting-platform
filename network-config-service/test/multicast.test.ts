import { describe, expect, it } from "vitest";
import { describeChanges } from "../src/describe.js";
import { firstBootPlan } from "../src/gateway.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { readMulticast } from "../src/multicast.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

const base = (multicast?: PortsConfig["multicast"]) => {
  const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
  c.ports[2].vlanIds = [20, 30, 40, 50];
  c.ports[2].tags = [{ id: 20, subnet: "10.20.20.0/24" }, { id: 30, subnet: "10.20.30.0/24" }, { id: 40, service: "LAN", name: "Headend", subnet: "10.20.40.0/24" }, { id: 50, service: "GUEST", subnet: "10.20.50.0/24" }];
  return { ...c, ...(multicast && { multicast }) };
};
const rules = (c: PortsConfig) => generateNftablesRuleset(c, zones).split("\n").map((l) => l.trim());
const passing = { networks: ["vlan20", "vlan30"], from: "vlan40", channels: ["239.1.1.0/24", "239.2.0.7"] };

describe("TV multicast", () => {
  it("asks on TV networks without passing anything between networks", () => {
    const c = base({ networks: ["vlan20"] });
    expect(checkPlan(c)).toEqual([]);
    expect(rules(c).join()).not.toContain("TV channels");
  });
  it("passes only the listed channels, and only from their network", () => {
    const c = base(passing);
    expect(checkPlan(c)).toEqual([]);
    expect(rules(c)).toContain('iifname "vlan40" oifname { "vlan20", "vlan30" } ip daddr { 239.1.1.0/24, 239.2.0.7 } meta l4proto udp accept comment "TV channels";');
    expect(rules(c)).toContain('iifname "vlan40" ip protocol igmp accept comment "IGMP";');
  });
  it("can be limited to the headend's address", () => {
    const c = base({ ...passing, sources: ["10.20.40.9"] });
    expect(checkPlan(c)).toEqual([]);
    expect(rules(c)).toContain('iifname "vlan40" oifname { "vlan20", "vlan30" } ip saddr { 10.20.40.9 } ip daddr { 239.1.1.0/24, 239.2.0.7 } meta l4proto udp accept comment "TV channels";');
  });
  it("never sends a channel back to the network it came from", () => {
    const c = base({ ...passing, from: "vlan20" });
    expect(checkPlan(c)).toEqual([]);
    expect(rules(c).find((l) => l.includes("TV channels"))).toContain('oifname "vlan30"');
  });
  it.each([
    ["the guest network", { networks: ["port2"] }, /Guests/],
    ["a guest VLAN", { networks: ["vlan50"] }, /Guests/],
    ["the staff network", { networks: ["port5"] }, /TV or private/],
    ["channels from guests", { ...passing, from: "vlan50" }, /Guests/],
    ["no channels", { ...passing, channels: undefined }, /channel/],
    ["channels without a network", { networks: ["vlan20"], channels: ["239.1.1.1"] }, /where the channels come from/],
    ["an ordinary address as a channel", { ...passing, channels: ["10.1.1.1"] }, /multicast/],
    ["the addresses networks need themselves", { ...passing, channels: ["224.0.0.0/8"] }, /multicast/],
    ["an unaligned range", { ...passing, channels: ["239.1.1.7/24"] }, /multicast/],
    ["nowhere to pass channels to", { ...passing, networks: ["vlan40"] }, /another network/],
    ["a network twice", { networks: ["vlan20", "vlan20"] }, /Duplicate/],
    ["a removed network", { networks: ["vlan999"] }, /Choose/],
  ])("refuses %s", (_, multicast, message) => {
    expect(checkPlan(base(multicast as PortsConfig["multicast"])).join()).toMatch(message);
  });
  it("says what changes in plain words", () => {
    expect(describeChanges(base(), base({ networks: ["vlan20"] }))).toContain("TV multicast: ask on TV network 20");
    expect(describeChanges(base(), base(passing))).toContain("TV multicast: ask on TV network 20, TV network 30. Pass 2 channel ranges from Headend");
    expect(describeChanges(base(passing), base())).toContain("TV multicast off");
  });
});

describe("what the multicast service reports", () => {
  const now = 1_800_000_000_000;
  const report = JSON.stringify({ at: now - 3000, networks: [{ id: "vlan20", querier: null, up: true }], channels: [{ group: "239.1.1.5", networks: ["vlan20"], listed: true, passing: true, mbps: 4.1 }], refused: ["239.9.9.9"] });
  it("is used while it is fresh", () => expect(readMulticast(report, now)).toMatchObject({ networks: [{ id: "vlan20" }], channels: [{ mbps: 4.1 }], refused: ["239.9.9.9"] }));
  it.each([["old", report, now + 60_000], ["missing", "", now], ["broken", "{", now], ["odd", "{\"at\":1}", now]])("is unknown when it is %s", (_, text, at) => expect(readMulticast(text, at)).toBeNull());
});
