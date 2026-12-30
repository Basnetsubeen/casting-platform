import { describe, expect, it } from "vitest";
import { firstBootPlan } from "../src/gateway.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

type Forward = NonNullable<PortsConfig["forwards"]>[number];
const camera: Forward = { name: "Camera recorder", protocol: "tcp", port: 8443, to: "10.10.40.10", toPort: 443 };
const plan = (...forwards: Forward[]): PortsConfig => ({ ...firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones), forwards });
/** Without the connection tag, which objects.test.ts checks. */
const rules = (c: PortsConfig) => generateNftablesRuleset(c, zones).replace(/ct mark set ct mark or 0x00[0-9a-f]{6} /g, "").split("\n").map((l) => l.trim());

describe("port forwarding", () => {
  it("opens one port to one staff device, from the internet port only", () => {
    expect(checkPlan(plan(camera))).toEqual([]);
    const made = rules(plan(camera));
    expect(made).toContain('iifname "port1" fib daddr type local tcp dport 8443 dnat to 10.10.40.10:443;');
    expect(made).toContain('iifname "port1" oifname "port5" ip daddr 10.10.40.10 tcp dport 443 ct status dnat counter accept comment "forward 0";');
  });

  it("can be limited to known addresses, in both chains", () => {
    const limited = plan({ ...camera, sources: ["198.51.100.7", "203.0.113.0/24"] });
    expect(checkPlan(limited)).toEqual([]);
    expect(rules(limited).filter((l) => l.includes("ip saddr { 198.51.100.7, 203.0.113.0/24 }"))).toHaveLength(2);
  });

  it("adds nothing to a gateway without forwards", () => {
    expect(rules(plan()).join()).not.toContain("prerouting");
  });

  it.each([
    ["a guest device", { to: "10.10.20.10" }, /staff, IPTV, PMS or private network/],
    ["the gateway itself", { to: "10.10.40.1" }, /another device/],
    ["the network address", { to: "10.10.40.0" }, /another device/],
    ["the broadcast address", { to: "10.10.40.255" }, /another device/],
    ["an address that is not here", { to: "192.0.2.4" }, /staff, IPTV, PMS or private network/],
    ["the console", { port: 3000 }, /used by this device/],
    ["SSH on this device", { port: 22 }, /used by this device/],
    ["a source that is not a network", { sources: ["203.0.113.5/24"] }, /source/i],
    ["a name that could break the settings file", { name: 'x"; flush ruleset' }, /Port forward 1/],
  ])("refuses %s", (_, change, message) => {
    expect(checkPlan(plan({ ...camera, ...change })).join()).toMatch(message);
  });

  it("refuses the same outside port twice, but allows TCP and UDP side by side", () => {
    expect(checkPlan(plan(camera, { ...camera, name: "Other", to: "10.10.40.11" })).join()).toMatch(/Duplicate/);
    expect(checkPlan(plan(camera, { ...camera, protocol: "udp" }))).toEqual([]);
  });

  it("keeps replies on the line they came in on when there is a second one", () => {
    const two = plan(camera);
    const wan = (gateway: string, address: string) => ({ staticWan: { address, gateway, dns: ["9.9.9.9"] }, uplink: { target: gateway, port: 443, weight: 1, tier: 1 } });
    Object.assign(two.ports[0], wan("198.51.100.1", "198.51.100.2/24"));
    two.ports[3] = { portId: "port4", interfaceName: "port4", role: "WAN", mode: "ACCESS", vlanIds: [], ...wan("203.0.113.1", "203.0.113.2/24") };
    expect(checkPlan(two)).toEqual([]);
    expect(rules(two)).toContain('iifname "port1" ct state new ct mark set 0x01000000;');
  });
});
