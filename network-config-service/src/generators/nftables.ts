import { numberOf, range } from "../plan.js";
import { MANAGEMENT_SUBNET, type PortsConfig, type ZoneConfig } from "../types.js";

export function generateNftablesRuleset(config: PortsConfig, zones: ZoneConfig): string {
  const wanPort = config.ports.find((p) => p.role === "WAN");
  const hotspotPort = config.ports.find((p) => p.role === "HOTSPOT");
  const trunkPort = config.ports.find((p) => p.role === "VLAN_TRUNK");
  const corporatePort = config.ports.find((p) => p.role === "CORPORATE");

  if (!wanPort || !hotspotPort || (!trunkPort && config.version !== 2) || !corporatePort) {
    throw new Error("nftables ruleset requires WAN, HOTSPOT, VLAN_TRUNK, and CORPORATE roles to be assigned");
  }

  const tvInterfaces = config.ports.flatMap((p) =>
    p.role === "IPTV" ? [p.interfaceName] : p.role === "VLAN_TRUNK" ? p.vlanIds.map((id) => "vlan" + id) : [],
  );
  const guests = config.ports.filter((p) => p.role === "HOTSPOT");
  const wans = config.ports.filter((p) => p.role === "WAN");
  const managed = config.version === 2;
  const local = config.ports.find((p) => p.role === "MGMT")?.interfaceName;

  const from = (f: { sources?: string[] }) => (f.sources ? ` ip saddr { ${f.sources.join(", ")} }` : "");
  const behind = (address: string) =>
    config.ports.find((p) => {
      if (!p.subnet) return false;
      const { start, end } = range(p.subnet);
      return numberOf(address) >= start && numberOf(address) <= end;
    })!.interfaceName;
  const flood = (iif: string) =>
    `    iifname "${iif}" ct state new add @guest_sources { ip saddr limit rate over 200/second burst 1000 packets } drop;`;

  const lines: string[] = [];
  // Delete-then-redeclare idiom: resets only this service's own tables
  // (identified by the hotelgw name prefix) instead of a blanket
  // `flush ruleset;`, which would also wipe unrelated netfilter state
  // owned by other things on the box (e.g. Docker's iptables-nft rules).
  // Declaring an empty table first makes `delete table <name>` valid even
  // on the very first apply, when the table doesn't exist yet.
  lines.push("table inet hotelgw {}");
  lines.push("delete table inet hotelgw;");
  lines.push("table ip hotelgw_nat {}");
  lines.push("delete table ip hotelgw_nat;");
  lines.push("");
  lines.push("table inet hotelgw {");
  // One address can't exhaust SSH or fill the connection table for everyone. Normal use stays far below both.
  lines.push("  set ssh_sources { type ipv4_addr; size 65535; flags dynamic,timeout; timeout 1m; }");
  lines.push("  set guest_sources { type ipv4_addr; size 65535; flags dynamic,timeout; timeout 1m; }");
  lines.push("  chain input {");
  lines.push("    type filter hook input priority 0; policy drop;");
  if (managed)
    for (const guest of guests) {
      lines.push(`    iifname "${guest.interfaceName}" ip saddr 0.0.0.0 udp dport 67 accept`);
      lines.push(`    iifname "${guest.interfaceName}" ip saddr != ${guest.subnet} drop`);
    }
  lines.push("    ct state established,related accept;");
  lines.push('    iifname "lo" accept;');
  lines.push("    tcp dport 22 ct state new add @ssh_sources { ip saddr limit rate over 60/minute burst 60 packets } drop;");
  for (const guest of guests) lines.push(flood(guest.interfaceName));
  // Dedicated overlay only. The relay also enforces engineer, site, port and expiry.
  lines.push(
    '    iifname "wg-support" ip saddr 10.253.0.0/16 ip daddr 10.252.0.0/16 tcp dport { 22, 443 } accept;',
  );
  lines.push(`    iifname "${corporatePort.interfaceName}" accept;`);
  for (const guest of guests) {
    lines.push(
      `    iifname "${guest.interfaceName}" udp dport 5353 accept comment "mDNS to Avahi reflector"`,
    );
    lines.push(`    iifname "${guest.interfaceName}" udp dport 67 accept comment "DHCP"`);
    // dnsmasq (run by portal-service) and the portal's port-80 redirect target.
    lines.push(`    iifname "${guest.interfaceName}" udp dport 53 accept comment "DNS (dnsmasq)"`);
    lines.push(`    iifname "${guest.interfaceName}" tcp dport 53 accept comment "DNS (dnsmasq)"`);
    lines.push(
      `    iifname "${guest.interfaceName}" tcp dport 8080 accept comment "Captive portal responder"`,
    );
  }
  for (const tvIf of tvInterfaces) {
    lines.push(`    iifname "${tvIf}" udp dport 5353 accept comment "mDNS to Avahi reflector"`);
    lines.push(`    iifname "${tvIf}" udp dport 67 accept comment "DHCP"`);
  }
  // The iptv-probe joins channel groups on the headend-facing port (WAN or a TV VLAN). Never on the guest interface.
  for (const iif of [...wans.map((w) => w.interfaceName), ...tvInterfaces]) {
    lines.push(
      `    iifname "${iif}" ip daddr 224.0.0.0/4 meta l4proto udp accept comment "IPTV multicast to health probe"`,
    );
    lines.push(`    iifname "${iif}" ip protocol igmp accept comment "IGMP for IPTV health probe"`);
  }
  if (managed) {
    if (!wanPort.staticWan)
      lines.push(`    iifname "${wanPort.interfaceName}" udp sport 67 udp dport 68 accept`);
    for (const p of config.ports)
      if (p.pool && p.role === "LAN") lines.push(`    iifname "${p.interfaceName}" udp dport 67 accept`);
  }
  if (local)
    lines.push(
      `    iifname "${local}" udp dport 67 accept comment "Management port DHCP"`,
      `    iifname "${local}" ip saddr ${MANAGEMENT_SUBNET} tcp dport { 22, 80 } accept comment "Management port: SSH and status page"`,
      `    iifname "${local}" icmp type echo-request accept`,
    );
  if (!managed)
    lines.push(
      `    iifname "${wanPort.interfaceName}" tcp dport 22 accept comment "SSH (key-only) for remote support"`,
    );
  lines.push("  }");
  lines.push("");
  lines.push("  chain forward {");
  lines.push("    type filter hook forward priority 0; policy drop;");
  lines.push('    iifname "wg-support" drop;', '    oifname "wg-support" drop;');
  if (managed) {
    for (const guest of guests) {
      lines.push(`    iifname "${guest.interfaceName}" meta nfproto ipv6 drop;`);
      lines.push(`    iifname "${guest.interfaceName}" ip saddr != ${guest.subnet} drop;`);
      for (const other of guests)
        if (other !== guest)
          lines.push(`    iifname "${guest.interfaceName}" oifname "${other.interfaceName}" drop;`);
    }
  }
  lines.push("    ct state established,related accept;");
  for (const guest of guests) lines.push(flood(guest.interfaceName));
  // Every app port is a Docker-published port, so by the time this chain sees the packet Docker
  // has DNATed it to a container IP; `ip daddr`/`tcp dport` would never match. Match the
  // conntrack original tuple instead. Docker is the only DNAT for these interfaces (port forwards
  // match the internet port only), so `ct status dnat` + original port means "a port published on this box",
  // whichever of the gateway's addresses the client used.
  const published = (iif: string, ports: number[], comment: string) =>
    lines.push(
      `    iifname "${iif}" meta l4proto tcp ct status dnat ct original proto-dst { ${ports.join(", ")} } accept comment "${comment}"`,
    );
  for (const guest of guests)
    published(guest.interfaceName, [5173, 4000, 4100], "Guest -> pairing page, pair API, casting proxy");
  for (const tvIf of tvInterfaces) {
    published(tvIf, [5173, 4000], "TV -> landing page + backend API");
  }
  published(corporatePort.interfaceName, [3000, 4000, 5173], "Corporate -> CMS, backend, TV preview");
  if (local) published(local, [3000, 4000], "Management port -> staff console");
  if (managed) {
    for (const rule of config.rules ?? []) {
      const source = config.ports.find((p) => p.portId === rule.from)!;
      const dest = config.ports.find((p) => p.portId === rule.to)!;
      const target = rule.destinationList
        ? " ip daddr { " +
          config.addressLists!.find((l) => l.name === rule.destinationList)!.entries.join(", ") +
          " }"
        : dest.subnet
          ? " ip daddr " + dest.subnet
          : "";
      // Internet blocks follow the service across all providers.
      for (const out of dest.role === "WAN" ? wans : [dest])
        lines.push(
          `    iifname "${rule.from}" oifname "${out.interfaceName}" ip saddr ${source.subnet}${target} ${rule.protocol} dport ${rule.port} ${rule.action};`,
        );
    }
    for (const f of config.forwards ?? [])
      lines.push(
        `    iifname "${wanPort.interfaceName}" oifname "${behind(f.to)}"${from(f)} ip daddr ${f.to} ${f.protocol} dport ${f.toPort} ct status dnat accept;`,
      );
    for (const p of config.ports)
      if (p.internet)
        for (const wanPort of wans)
          lines.push(
            `    iifname "${p.interfaceName}" oifname "${wanPort.interfaceName}" ip saddr ${p.subnet} accept;`,
          );
  } else {
    lines.push(
      `    iifname "${corporatePort.interfaceName}" oifname "${wanPort.interfaceName}" accept comment "Corporate -> internet"`,
    );
    lines.push(
      `    iifname "${hotspotPort.interfaceName}" oifname "${wanPort.interfaceName}" accept comment "Guest -> internet"`,
    );
  }
  // Docker bridge traffic must not hit the default-drop forward policy.
  lines.push('    iifname "docker0" accept comment "Docker default bridge"');
  lines.push('    iifname "br-*" accept comment "Docker compose bridges"');
  lines.push("  }");
  lines.push("");
  lines.push("  chain output {");
  lines.push("    type filter hook output priority 0; policy accept;");
  lines.push("  }");
  lines.push("}");
  lines.push("");
  lines.push("table ip hotelgw_nat {");
  if (config.forwards?.length) {
    lines.push("  chain prerouting {");
    // Before Docker's own published ports, which use -100.
    lines.push("    type nat hook prerouting priority -110;");
    for (const f of config.forwards)
      lines.push(
        `    iifname "${wanPort.interfaceName}" fib daddr type local${from(f)} ${f.protocol} dport ${f.port} dnat to ${f.to}:${f.toPort};`,
      );
    lines.push("  }");
  }
  lines.push("  chain postrouting {");
  lines.push("    type nat hook postrouting priority 100;");
  for (const wanPort of wans) lines.push(`    oifname "${wanPort.interfaceName}" masquerade;`);
  lines.push("  }");
  lines.push("}");
  lines.push("");

  return lines.join("\n");
}
