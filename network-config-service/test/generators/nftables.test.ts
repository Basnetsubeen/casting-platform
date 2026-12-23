import { describe, it, expect } from "vitest";
import { generateNftablesRuleset } from "../../src/generators/nftables.js";
import { defaultPortsConfig, DEFAULT_ZONE_CONFIG } from "../../src/types.js";

describe("generateNftablesRuleset", () => {
  it("resets only this service's own tables before declaring them, so stale rules from a prior apply never persist without touching other netfilter users (e.g. Docker) on the box", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    const nonEmptyLines = ruleset.split("\n").filter((line) => line.trim().length > 0);
    expect(nonEmptyLines.slice(0, 4)).toEqual([
      "table inet hotelgw {}",
      "delete table inet hotelgw;",
      "table ip hotelgw_nat {}",
      "delete table ip hotelgw_nat;",
    ]);
    expect(ruleset).not.toContain("flush ruleset;");
  });

  it("names its tables with a service-owned prefix so they cannot collide with other netfilter users on the box", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).toContain("table inet hotelgw {");
    expect(ruleset).toContain("table ip hotelgw_nat {");
    expect(ruleset).not.toContain("table inet filter {");
    expect(ruleset).not.toContain("table ip nat {");
  });

  it("limits the support interface to management listeners and prevents routed access", () => {
    const rules = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    const [input, forward] = rules.split("chain forward {");
    expect(input).toContain('iifname "wg-support" ip saddr 10.253.0.0/16 ip daddr 10.252.0.0/16 tcp dport { 22, 443 } accept;');
    for (const direction of ["iifname","oifname"]) {
      const drop = forward.indexOf(direction + ' "wg-support" drop;');
      expect(drop).toBeGreaterThan(0);
      expect(drop).toBeLessThan(forward.indexOf("ct state established"));
    }
  });

  it("limits new SSH and guest connections per address, after established traffic is let through", () => {
    const [input, forward] = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG).split("chain forward {");
    const guest = 'iifname "port2" ct state new add @guest_sources { ip saddr limit rate over 200/second burst 1000 packets } drop;';
    const ssh = "tcp dport 22 ct state new add @ssh_sources { ip saddr limit rate over 60/minute burst 60 packets } drop;";
    for (const [chain, rule] of [[input, ssh], [input, guest], [forward, guest]]) {
      expect(chain.indexOf(rule)).toBeGreaterThan(chain.indexOf("ct state established"));
    }
    expect(input.indexOf(ssh)).toBeLessThan(input.indexOf('iifname "port5" accept;'));
    expect(input.indexOf(ssh)).toBeLessThan(input.indexOf("dport 22 accept"));
  });

  it("defaults forward and input chains to drop", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).toContain("type filter hook input priority 0; policy drop;");
    expect(ruleset).toContain("type filter hook forward priority 0; policy drop;");
  });

  // Docker DNATs published ports before the forward hook, so rules must match the original tuple.
  const rule = (iif: string, ports: string, comment: string) =>
    `iifname "${iif}" meta l4proto tcp ct status dnat ct original proto-dst { ${ports} } accept comment "${comment}"`;

  it("allows Guest -> the pairing page, pair API and casting proxy, matched on the pre-DNAT port", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).toContain(rule("port2", "5173, 4000, 4100", "Guest -> pairing page, pair API, casting proxy"));
  });

  it("allows each TV VLAN interface -> the landing page and backend API", () => {
    const config = defaultPortsConfig();
    const trunk = config.ports.find((p) => p.role === "VLAN_TRUNK")!;
    trunk.vlanIds = [30, 31];

    const ruleset = generateNftablesRuleset(config, DEFAULT_ZONE_CONFIG);

    expect(ruleset).toContain(rule("vlan30", "5173, 4000", "TV -> landing page + backend API"));
    expect(ruleset).toContain(rule("vlan31", "5173, 4000", "TV -> landing page + backend API"));
  });

  it("accepts IPTV multicast and IGMP on WAN and TV VLANs for the health probe, never on the guest interface", () => {
    const config = defaultPortsConfig();
    config.ports.find((p) => p.role === "VLAN_TRUNK")!.vlanIds = [30];
    const ruleset = generateNftablesRuleset(config, DEFAULT_ZONE_CONFIG);
    const wan = config.ports.find((p) => p.role === "WAN")!.interfaceName;
    const hotspot = config.ports.find((p) => p.role === "HOTSPOT")!.interfaceName;
    for (const iif of [wan, "vlan30"]) {
      expect(ruleset).toContain(`iifname "${iif}" ip daddr 224.0.0.0/4 meta l4proto udp accept comment "IPTV multicast to health probe"`);
      expect(ruleset).toContain(`iifname "${iif}" ip protocol igmp accept comment "IGMP for IPTV health probe"`);
    }
    expect(ruleset).not.toMatch(new RegExp(`iifname "${hotspot}" [^\\n]*(224\\.0\\.0\\.0/4|igmp)`));
  });

  it("allows Corporate -> CMS, backend and TV preview, and no longer opens the unpublished Postgres port", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).toContain(rule("port5", "3000, 4000, 5173", "Corporate -> CMS, backend, TV preview"));
    expect(ruleset).not.toContain("5432");
  });

  it("never matches forward rules on the post-DNAT destination, which is a container IP and would never match", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    const forwardChain = ruleset.slice(ruleset.indexOf("chain forward {"), ruleset.indexOf("chain output {"));
    expect(forwardChain).not.toMatch(/ip daddr|tcp dport/);
  });

  it("does not forward published app ports from the WAN, since Docker publishes them on every address", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).not.toMatch(/iifname "port1" .*ct original proto-dst/);
  });

  it("masquerades outbound traffic on the WAN interface", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).toContain('oifname "port1" masquerade;');
  });

  it("accepts SSH on the WAN interface so remote support survives the boot-time default-drop input policy", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).toContain(
      'iifname "port1" tcp dport 22 accept comment "SSH (key-only) for remote support"',
    );
  });

  it("tracks the WAN role's interface for the SSH accept when WAN is on another port", () => {
    const config = defaultPortsConfig();
    const oldWan = config.ports.find((p) => p.portId === "port1")!;
    const newWan = config.ports.find((p) => p.portId === "port4")!;
    oldWan.role = "SPARE";
    newWan.role = "WAN";

    const ruleset = generateNftablesRuleset(config, DEFAULT_ZONE_CONFIG);

    expect(ruleset).toContain(
      'iifname "port4" tcp dport 22 accept comment "SSH (key-only) for remote support"',
    );
    expect(ruleset).not.toContain('iifname "port1" tcp dport 22');
  });

  it("forwards traffic entering from Docker's default and compose bridges so container networking is not cut by the default-drop forward policy", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    const forwardChain = ruleset.slice(ruleset.indexOf("chain forward {"), ruleset.indexOf("chain output {"));
    expect(forwardChain).toContain('iifname "docker0" accept comment "Docker default bridge"');
    expect(forwardChain).toContain('iifname "br-*" accept comment "Docker compose bridges"');
  });

  it("never accepts forwarding towards Docker bridges, which would expose every published container port to guest VLANs", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).not.toContain('oifname "br-*"');
    expect(ruleset).not.toContain('oifname "docker0"');
  });

  it("throws if a required role is missing", () => {
    const config = defaultPortsConfig();
    const wan = config.ports.find((p) => p.role === "WAN")!;
    wan.role = "SPARE";
    wan.vlanIds = [];
    expect(() => generateNftablesRuleset(config, DEFAULT_ZONE_CONFIG)).toThrow(
      /requires WAN, HOTSPOT, VLAN_TRUNK, and CORPORATE/,
    );
  });

  it("lets guests reach dnsmasq's DNS and the captive portal responder on the gateway", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).toContain('iifname "port2" udp dport 53 accept comment "DNS (dnsmasq)"');
    expect(ruleset).toContain('iifname "port2" tcp dport 53 accept comment "DNS (dnsmasq)"');
    expect(ruleset).toContain('iifname "port2" tcp dport 8080 accept comment "Captive portal responder"');
  });

  it("never touches the captive portal's own table, so a ports apply keeps guests signed in", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).not.toContain("hotelgw_portal");
  });
});
