import { describe, it, expect } from "vitest";
import { generateNftablesRuleset } from "../../src/generators/nftables.js";
import { defaultPortsConfig, DEFAULT_ZONE_CONFIG } from "../../src/types.js";

describe("generateNftablesRuleset", () => {
  it("flushes the existing ruleset before declaring tables, so stale rules from a prior apply never persist", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    const firstNonEmptyLine = ruleset.split("\n").find((line) => line.trim().length > 0);
    expect(firstNonEmptyLine).toBe("flush ruleset;");
  });

  it("defaults forward and input chains to drop", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).toContain("type filter hook input priority 0; policy drop;");
    expect(ruleset).toContain("type filter hook forward priority 0; policy drop;");
  });

  it("allows Guest -> Ops IP on ports 4000 and 4100 only", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).toContain(
      'iifname "eth1" ip daddr 10.10.40.10 tcp dport { 4000, 4100 } accept comment "Guest -> backend pair API + casting proxy"',
    );
  });

  it("allows each TV VLAN interface -> Ops IP on port 4000", () => {
    const config = defaultPortsConfig();
    const trunk = config.ports.find((p) => p.role === "VLAN_TRUNK")!;
    trunk.vlanIds = [30, 31];

    const ruleset = generateNftablesRuleset(config, DEFAULT_ZONE_CONFIG);

    expect(ruleset).toContain(
      'iifname "vlan30" ip daddr 10.10.40.10 tcp dport 4000 accept comment "TV -> backend pairing API"',
    );
    expect(ruleset).toContain(
      'iifname "vlan31" ip daddr 10.10.40.10 tcp dport 4000 accept comment "TV -> backend pairing API"',
    );
  });

  it("allows Corporate -> Ops IP on CMS, backend, and Postgres ports", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).toContain(
      'iifname "eth4" ip daddr 10.10.40.10 tcp dport { 3000, 4000, 5432 } accept comment "Corporate -> CMS + backend + DB"',
    );
  });

  it("masquerades outbound traffic on the WAN interface", () => {
    const ruleset = generateNftablesRuleset(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    expect(ruleset).toContain('oifname "eth0" masquerade;');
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
});
