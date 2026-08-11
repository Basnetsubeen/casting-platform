import type { PortsConfig, ZoneConfig } from "../types.js";

export function generateNftablesRuleset(config: PortsConfig, zones: ZoneConfig): string {
  const wanPort = config.ports.find((p) => p.role === "WAN");
  const hotspotPort = config.ports.find((p) => p.role === "HOTSPOT");
  const trunkPort = config.ports.find((p) => p.role === "VLAN_TRUNK");
  const corporatePort = config.ports.find((p) => p.role === "CORPORATE");

  if (!wanPort || !hotspotPort || !trunkPort || !corporatePort) {
    throw new Error(
      "nftables ruleset requires WAN, HOTSPOT, VLAN_TRUNK, and CORPORATE roles to be assigned",
    );
  }

  const tvInterfaces = trunkPort.vlanIds.map((id) => `vlan${id}`);
  const opsIp = zones.gatewayOpsIp;

  const lines: string[] = [];
  lines.push("flush ruleset;");
  lines.push("");
  lines.push("table inet filter {");
  lines.push("  chain input {");
  lines.push("    type filter hook input priority 0; policy drop;");
  lines.push("    ct state established,related accept;");
  lines.push('    iifname "lo" accept;');
  lines.push(`    iifname "${corporatePort.interfaceName}" accept;`);
  lines.push(
    `    iifname "${hotspotPort.interfaceName}" udp dport 5353 accept comment "mDNS to Avahi reflector"`,
  );
  lines.push(`    iifname "${hotspotPort.interfaceName}" udp dport 67 accept comment "DHCP"`);
  for (const tvIf of tvInterfaces) {
    lines.push(`    iifname "${tvIf}" udp dport 5353 accept comment "mDNS to Avahi reflector"`);
    lines.push(`    iifname "${tvIf}" udp dport 67 accept comment "DHCP"`);
  }
  lines.push("  }");
  lines.push("");
  lines.push("  chain forward {");
  lines.push("    type filter hook forward priority 0; policy drop;");
  lines.push("    ct state established,related accept;");
  lines.push(
    `    iifname "${hotspotPort.interfaceName}" ip daddr ${opsIp} tcp dport { 4000, 4100 } accept comment "Guest -> backend pair API + casting proxy"`,
  );
  for (const tvIf of tvInterfaces) {
    lines.push(
      `    iifname "${tvIf}" ip daddr ${opsIp} tcp dport 4000 accept comment "TV -> backend pairing API"`,
    );
  }
  lines.push(
    `    iifname "${corporatePort.interfaceName}" ip daddr ${opsIp} tcp dport { 3000, 4000, 5432 } accept comment "Corporate -> CMS + backend + DB"`,
  );
  lines.push(
    `    iifname "${corporatePort.interfaceName}" oifname "${wanPort.interfaceName}" accept comment "Corporate -> internet"`,
  );
  lines.push(
    `    iifname "${hotspotPort.interfaceName}" oifname "${wanPort.interfaceName}" accept comment "Guest -> internet"`,
  );
  lines.push("  }");
  lines.push("");
  lines.push("  chain output {");
  lines.push("    type filter hook output priority 0; policy accept;");
  lines.push("  }");
  lines.push("}");
  lines.push("");
  lines.push("table ip nat {");
  lines.push("  chain postrouting {");
  lines.push("    type nat hook postrouting priority 100;");
  lines.push(`    oifname "${wanPort.interfaceName}" masquerade;`);
  lines.push("  }");
  lines.push("}");
  lines.push("");

  return lines.join("\n");
}
