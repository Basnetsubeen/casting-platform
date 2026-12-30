import { paths, programs, uses, linksFor } from "../transit.js";
import { numberOf, range } from "../plan.js";
import { ipsecName, limited, LINE_MASK, lineMark, MANAGEMENT_SUBNET, nameSet, networks, OPENED_MARK, VPN_INTERFACE, type HotelNetwork, type PortsConfig, type Service, type ZoneConfig } from "../types.js";

// Numeric seconds from midnight UTC. An overnight window belongs to its starting day.
// Keep both pieces in the same rule position, with the same counter label.
function when(rule: NonNullable<PortsConfig["rules"]>[number]): string[] {
  if (!rule.window) return [""];
  const {days, start, end} = rule.window;
  const span = (week: number[], from: number, until: number) =>
    " meta day { " + week.join(", ") + " }" +
    (from ? " meta hour >= " + from * 60 : "") +
    (until < 1440 ? " meta hour < " + until * 60 : "");
  if (start < end) return [span(days, start, end)];
  const parts = [span(days, start, 1440)];
  if (end) parts.push(span(days.map(day => (day + 1) % 7), 0, end));
  return parts;
}

const portMatch = ({ protocol = "any", port, portEnd }: Partial<Service>) =>
  protocol === "any" ? "" : ` ${protocol} dport ${port}${portEnd ? "-" + portEnd : ""}`;
const oneOf = (ports: { interfaceName: string }[]) => `{ ${ports.map((p) => `"${p.interfaceName}"`).join(", ")} }`;

/** People and sister hotels reach only the networks ticked for them. Staff-network access includes the console. */
function vpnRules({ vpn, tunnels = [] }: PortsConfig, find: (id: string) => HotelNetwork): string[] {
  const site = (via: string) => (p: { networks: string[]; access: string[] }) => ({ via, at: `{ ${p.networks.join(", ")} }`, access: p.access, site: true });
  const peers = [
    ...(vpn?.staff ?? []).map((p) => ({ via: VPN_INTERFACE, at: p.address, access: p.access, site: false })),
    ...(vpn?.sites ?? []).map(site(VPN_INTERFACE)),
    ...tunnels.map((t) => site(ipsecName(t.id))(t)),
  ];
  return peers.flatMap(({ via, at, access, site }) =>
    access.map(find).flatMap((n) => [
      `    iifname "${via}" oifname "${n.id}" ip saddr ${at} ip daddr ${n.subnet} accept;`,
      ...(site ? [`    iifname "${n.id}" oifname "${via}" ip saddr ${n.subnet} ip daddr ${at} accept;`] : []),
      ...(n.role === "CORPORATE" ? [`    iifname "${via}" ip saddr ${at} meta l4proto tcp ct status dnat ct original proto-dst { 3000, 4000 } accept;`] : []),
    ]),
  );
}

/** The services of a one-to-one address that answer from outside. */
const opened = (m: { tcp?: string[]; udp?: string[] }) =>
  (["tcp", "udp"] as const).flatMap((p) => (m[p]?.length ? [[p, `{ ${m[p]!.join(", ")} }`]] : []));

export function generateNftablesRuleset(config: PortsConfig, zones: ZoneConfig): string {
  const wanPort = config.ports.find((p) => p.role === "WAN");
  const hotspotPort = config.ports.find((p) => p.role === "HOTSPOT");
  const trunkPort = config.ports.find((p) => p.role === "VLAN_TRUNK");
  const corporatePort = config.ports.find((p) => p.role === "CORPORATE");

  if (!wanPort || (!hotspotPort && config.version !== 2) || (!trunkPort && config.version !== 2) || !corporatePort) {
    throw new Error("nftables ruleset requires WAN, HOTSPOT, VLAN_TRUNK, and CORPORATE roles to be assigned");
  }

  const managed = config.version === 2;
  const inside = networks(config);
  const find = (id: string) => inside.find((n) => n.id === id)!;
  const tvInterfaces = managed ? inside.filter((n) => n.role === "IPTV").map((n) => n.id) : trunkPort!.vlanIds.map((id) => "vlan" + id);
  const guests: { interfaceName: string; subnet?: string }[] = managed
    ? inside.filter((n) => n.role === "HOTSPOT").map((n) => ({ interfaceName: n.id, subnet: n.subnet }))
    : [hotspotPort!];
  const wans = config.ports.filter((p) => p.role === "WAN");
  const protectedNets = new Set((config.nat ?? []).filter(n => n.wan === "relay").map(n => n.from));
  const exits = (id: string) => protectedNets.has(id) ? ["au-relay"] : wans.map(w => w.interfaceName);
  const lineOf = (f: { wan?: string }) => wans.find((w) => w.portId === f.wan)?.interfaceName ?? wanPort.interfaceName;
  /** Where a line rule ends. uplinks.ts refills these chains as the lines change. */
  const send = (s: { wan: string; only?: boolean }) =>
    s.wan === "best" ? "goto best_line;" : !s.only && limited(wans.find((w) => w.portId === s.wan)) ? `goto line_${s.wan};` : `ct mark set ${lineMark(s.wan)} meta mark set ${lineMark(s.wan)} accept;`;
  const list = (name?: string) => (name ? "{ " + config.addressLists!.find((l) => l.name === name)!.entries.join(", ") + " }" : null);
  /** Where a line rule sends traffic: a list of addresses, or the ones the guest DNS found for its names. */
  const bound = (s: { destinationList?: string; sites?: string[] }) => (s.destinationList ? " ip daddr " + list(s.destinationList) : s.sites ? " ip daddr @" + nameSet(s.sites) : "");
  const local = config.ports.find((p) => p.role === "MGMT")?.interfaceName;

  const from = (f: { sourceList?: string; sources?: string[] }) => f.sourceList ? " ip saddr " + list(f.sourceList) : (f.sources ? ` ip saddr { ${f.sources.join(", ")} }` : "");
  const behind = (address: string) =>
    inside.find((n) => {
      const { start, end } = range(n.subnet);
      return numberOf(address) >= start && numberOf(address) <= end;
    })!.id;
  /** The gateway's own address on a network, which it uses for connections it carries on for that network. */
  const own = (subnet: string) => {
    const n = range(subnet).start + 1;
    return [24, 16, 8, 0].map((bits) => Math.floor(n / 2 ** bits) % 256).join(".");
  };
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
  // On a floor-per-VLAN deployment the old cross product ran on *every*
  // forwarded packet, including established sessions. Index the pairs once.
  // Keep the same-interface case subject to the usual downstream policies.
  const indexedGuests = managed && guests.length >= 4;
  if (indexedGuests) {
    const pairs = guests.map(g => '"' + g.interfaceName + '" . "' + g.interfaceName + '"');
    const sources = guests.map(g => '"' + g.interfaceName + '" . ' + g.subnet);
    lines.push(`  set guest_if { type ifname; elements = ${oneOf(guests)}; }`);
    lines.push(`  set guest_local { type ifname . ifname; elements = { ${pairs.join(", ")} }; }`);
    lines.push(`  set guest_prefix { type ifname . ipv4_addr; flags interval; elements = { ${sources.join(", ")} }; }`);
  }
  // shortcut: applying new rules empties these, and they fill again as names are looked up, within five minutes. Keep them in a table of their own if that shows.
  for (const set of new Set((config.steering ?? []).flatMap((r) => (r.sites ? [nameSet(r.sites)] : [])))) lines.push(`  set ${set} { type ipv4_addr; flags timeout; timeout 1d; size 65535; }`);
  lines.push("  chain input {");
  lines.push("    type filter hook input priority 0; policy drop;");
  const dark = (way: string) => { if (managed) for (const n of inside) if (n.off) lines.push(`    ${way} "${n.id}" drop comment "Network is off";`); };
  dark("iifname");
  if (indexedGuests) {
    lines.push("    iifname @guest_if ip saddr 0.0.0.0 udp dport 67 accept;");
    lines.push("    iifname @guest_if iifname . ip saddr != @guest_prefix counter drop;");
  } else if (managed)
    for (const guest of guests) {
      lines.push(`    iifname "${guest.interfaceName}" ip saddr 0.0.0.0 udp dport 67 accept`);
      lines.push(`    iifname "${guest.interfaceName}" ip saddr != ${guest.subnet} drop`);
    }
  if (config.dynamic) {
    const all=programs(config.dynamic);
    const packets = {bgp:"tcp dport 179",ospf:"ip protocol 89",rip:"udp dport 520",eigrp:"ip protocol 88"};
    for (const [i,{link,peer,key,port,local}] of paths(config.dynamic).entries()) {
      if (key) {
        lines.push('    iifname "'+config.dynamic.link+'" ip saddr '+key.endpoint+' udp dport '+port+' accept;');
        lines.push('    udp dport '+port+' drop;');
        lines.push('    iifname != "'+link+'" ip saddr '+peer+' drop;');
        lines.push('    iifname != "'+link+'" ip daddr '+local+' drop;');
      }
      if(key && config.dynamic.bfd && all.some(row=>uses(row,i) && (row.protocol==="bgp"||row.protocol==="ospf")))
        lines.push('    iifname "' + link + '" ip saddr ' + peer + ' ip daddr '+local+' ip ttl 255 udp dport 3784 accept;');
      if (key && config.dynamic.bfdAdaptive && all.some(row => uses(row,i) && (row.protocol === "bgp" || row.protocol === "ospf")))
        lines.push('    iifname "' + link + '" ip saddr ' + peer + ' ip daddr ' + local + ' icmp type echo-request limit rate 10/second accept;');
      for (const row of all) if(uses(row,i))
        lines.push('    iifname "' + link + '" ip saddr ' + peer + ' ' + packets[row.protocol] + ' accept;');
    }
    if(config.dynamic.bfd)lines.push('    iifname != "lo" udp dport { 3784, 3785, 4784 } drop;');
    // No fallback to broad staff permissions for routing packets.
    for(const row of all) lines.push('    iifname != "lo" '+packets[row.protocol]+' drop;');
  }
  lines.push("    ct state established,related accept;");
  lines.push('    iifname "lo" accept;');
  if (protectedNets.size) lines.push('    iifname { "au-path1", "au-path2" } ip saddr 10.254.246.6 ip daddr 10.254.246.5 udp dport 51903 accept;');
  // The addresses and ports of os-image/…/hotel-pair. Everything on the cable itself is encrypted.
  const spare = config.ports.find((p) => p.role === "PAIR")?.interfaceName;
  if (spare) lines.push('    iifname != "wg-pair" ip daddr 169.254.213.0/30 drop comment "Spare device: only over its own cable"');
  // Opened connections end here instead of passing the forward chain, so the same policies are applied to them.
  if (managed) lines.push(`    meta mark and ${OPENED_MARK} != 0 jump opened;`);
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
  if (managed)
    for (const n of inside)
      if (n.access && n.role !== "HOTSPOT") lines.push(`    iifname "${n.id}" ip saddr ${n.subnet} udp dport { 1812, 1813 } accept comment "Access points and switches"`);
  for (const tvIf of tvInterfaces) {
    lines.push(`    iifname "${tvIf}" udp dport 5353 accept comment "mDNS to Avahi reflector"`);
    lines.push(`    iifname "${tvIf}" udp dport 67 accept comment "DHCP"`);
  }
  // The iptv-probe joins channel groups on the headend-facing port (WAN or a TV VLAN). Never on the guest interface.
  for (const iif of [...wans.map((w) => w.portId), ...tvInterfaces]) {
    lines.push(
      `    iifname "${iif}" ip daddr 224.0.0.0/4 meta l4proto udp accept comment "IPTV multicast to health probe"`,
    );
    lines.push(`    iifname "${iif}" ip protocol igmp accept comment "IGMP for IPTV health probe"`);
  }
  if (managed) {
    const tv = config.multicast;
    for (const n of new Set([...(tv?.networks ?? []), ...(tv?.from ? [tv.from] : [])]))
      if (!tvInterfaces.includes(n) && !wans.some((w) => w.portId === n)) lines.push(`    iifname "${n}" ip protocol igmp accept comment "IGMP";`);
    for (const wan of wans) if (!wan.staticWan && !wan.pppoe) lines.push(`    iifname "${wan.interfaceName}" udp sport 67 udp dport 68 accept`);
    for (const n of inside) if (n.pool && n.dhcp && n.role === "LAN") lines.push(`    iifname "${n.id}" udp dport 67 accept`);
    if (config.vpn) {
      for (const wan of wans) lines.push(`    iifname "${wan.interfaceName}" udp dport ${config.vpn.port} accept comment "VPN";`);
      lines.push(`    iifname "${VPN_INTERFACE}" icmp type echo-request accept;`);
    }
    if (config.tunnels?.length) {
      const known = config.tunnels.every((t) => t.remote && /^[\d.]+$/.test(t.remote)) ? ` ip saddr { ${[...new Set(config.tunnels.map((t) => t.remote))].join(", ")} }` : "";
      for (const wan of wans) lines.push(`    iifname "${wan.interfaceName}"${known} udp dport { 500, 4500 } accept comment "IPsec";`, `    iifname "${wan.interfaceName}"${known} ip protocol esp accept comment "IPsec";`);
      lines.push('    iifname "ipsec*" icmp type echo-request accept;');
    }
  }
  if (local)
    lines.push(
      `    iifname "${local}" udp dport 67 accept comment "Management port DHCP"`,
      `    iifname "${local}" ip saddr ${MANAGEMENT_SUBNET} tcp dport { 22, 80 } accept comment "Management port: SSH and status page"`,
      `    iifname "${local}" icmp type echo-request accept`,
    );
  if (spare)
    lines.push(
      `    iifname "${spare}" ip saddr 169.254.212.0/30 udp dport 51830 accept comment "Spare device"`,
      '    iifname "wg-pair" ip saddr 169.254.213.0/30 udp dport 5481 accept comment "Spare device"',
      '    iifname "wg-pair" ip saddr 169.254.213.0/30 tcp dport { 5432, 5480 } accept comment "Spare device"',
    );
  if (!managed)
    lines.push(
      `    iifname "${wanPort.interfaceName}" tcp dport 22 accept comment "SSH (key-only) for remote support"`,
    );
  lines.push("  }");
  lines.push("");
  if (managed) {
    lines.push("  chain opened {");
    // Only internet connections are opened, so policies between hotel networks can't match.
    for (const [i, rule] of (config.rules ?? []).entries()) {
      if (rule.off || inside.some((n) => n.id === rule.to)) continue;
      const target = list(rule.destinationList);
      for (const during of when(rule)) lines.push(`    iifname "${rule.from}" ip saddr ${list(rule.sourceList) ?? find(rule.from).subnet}${target ? " ip daddr " + target : ""}${portMatch(rule)}${during} counter ${rule.action} comment "policy ${i}";`);
    }
    for (const n of inside) if (n.internet) lines.push(`    iifname "${n.id}" ip saddr ${n.subnet} accept;`);
    lines.push("    drop;", "  }", "");
  }
  const secure=config.dynamic?.peers ? paths(config.dynamic) : [];
  const protect=()=>{
    if (!secure.length) return;
    const allowed='{ '+secure.map(n=>'"'+n.link+'"').join(', ')+' }';
    lines.push('    ip daddr 10.254.250.0/27 oifname != '+allowed+' drop;');
    for (const row of programs(config.dynamic!)) {
      const permitted='{ '+linksFor(row).map(n=>'"'+n.link+'"').join(', ')+' }';
      for (const prefix of row.imports) lines.push('    ip daddr '+prefix+' oifname != '+permitted+' drop;');
    }
  };
  lines.push("  chain forward {");
  lines.push("    type filter hook forward priority 0; policy drop;");
  protect();
  dark("iifname");
  dark("oifname");
  lines.push('    iifname "wg-support" drop;', '    oifname "wg-support" drop;');
  if (indexedGuests) {
    lines.push("    iifname @guest_if meta nfproto ipv6 drop;");
    lines.push("    iifname @guest_if iifname . ip saddr != @guest_prefix counter drop;");
    lines.push("    iifname @guest_if oifname @guest_if iifname . oifname != @guest_local counter drop;");
  } else if (managed) {
    for (const guest of guests) {
      lines.push(`    iifname "${guest.interfaceName}" meta nfproto ipv6 drop;`);
      lines.push(`    iifname "${guest.interfaceName}" ip saddr != ${guest.subnet} drop;`);
      for (const other of guests)
        if (other !== guest)
          lines.push(`    iifname "${guest.interfaceName}" oifname "${other.interfaceName}" drop;`);
    }
  }
  // No direct ISP fallback, even for established sessions during relay maintenance.
  for (const id of protectedNets)
    lines.push(`    iifname "${id}" oifname ${oneOf(wans)} counter drop comment "Relay required";`);
  // Encryption leaves less room in each packet. Both ends hear the smaller size when they connect.
  if (config.tunnels?.length) for (const way of ["iifname", "oifname"]) lines.push(`    ${way} "ipsec*" tcp flags syn / syn,rst tcp option maxseg size set 1360;`);
  if (wans.some((w) => w.pppoe)) for (const way of ["iifname", "oifname"]) lines.push(`    ${way} "pppoe*" tcp flags syn / syn,rst tcp option maxseg size > 1452 tcp option maxseg size set 1452;`);
  lines.push("    ct state established,related accept;");
  if (managed && config.multicast?.from) {
    const { from: source, networks: to, channels } = config.multicast, others = to.filter((n) => n !== source);
    lines.push(`    iifname "${source}" oifname ${others.length > 1 ? oneOf(others.map((interfaceName) => ({ interfaceName }))) : `"${others[0]}"`}${from(config.multicast)} ip daddr { ${channels!.join(", ")} } meta l4proto udp accept comment "TV channels";`);
  }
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
    // A network kept to one line is stopped before any policy could let it out on another.
    for (const s of config.steering ?? []) {
      const others = wans.filter((w) => w.portId !== s.wan);
      if (s.only && others.length)
        lines.push(`    iifname "${s.from}" oifname ${oneOf(others)}${bound(s)}${portMatch(s)} drop;`);
    }
    for (const [i, rule] of (config.rules ?? []).entries()) {
      if (rule.off) continue;
      const to = inside.find((n) => n.id === rule.to);
      const target = list(rule.destinationList) ?? to?.subnet;
      // Only an explicit LAN-to-transit policy can reach learned networks.
      if (config.dynamic && (rule.action === "drop" || config.dynamic.forwardFrom?.includes(rule.from)) && rule.to === config.dynamic.link && !rule.destinationList && find(rule.from).role === "LAN")
        for (const row of programs(config.dynamic)) for (const prefix of row.imports)
          for (const path of linksFor(row)) for (const during of when(rule)) lines.push(`    iifname "${rule.from}" oifname "${path.link}" ip saddr ${list(rule.sourceList) ?? find(rule.from).subnet} ip daddr ${prefix}${portMatch(rule)}${during} counter ${rule.action} comment "routed policy ${i}";`);
      // An internet policy covers every line.
      for (const out of to ? [to.id] : exits(rule.from)) for (const during of when(rule))
        lines.push(
          `    iifname "${rule.from}" oifname "${out}" ip saddr ${list(rule.sourceList) ?? find(rule.from).subnet}${target ? " ip daddr " + target : ""}${portMatch(rule)}${during} counter ${rule.action} comment "policy ${i}";`,
        );
    }
    for (const f of (config.forwards ?? []).filter((entry) => !entry.off))
      lines.push(
        `    iifname "${lineOf(f)}" oifname "${behind(f.to)}"${from(f)} ip daddr ${f.to} ${f.protocol} dport ${f.toPort} ct status dnat accept;`,
      );
    for (const m of config.mappings ?? [])
      for (const [protocol, ports] of opened(m))
        lines.push(`    iifname "${lineOf(m)}" oifname "${behind(m.to)}"${from(m)} ip daddr ${m.to} ${protocol} dport ${ports} ct status dnat accept;`);
    lines.push(...vpnRules(config, find));
    for (const n of inside)
      if (n.internet)
        for (const out of exits(n.id)) lines.push(`    iifname "${n.id}" oifname "${out}" ip saddr ${n.subnet} accept;`);
  } else {
    lines.push(
      `    iifname "${corporatePort.interfaceName}" oifname "${wanPort.interfaceName}" accept comment "Corporate -> internet"`,
    );
    lines.push(
      `    iifname "${hotspotPort!.interfaceName}" oifname "${wanPort.interfaceName}" accept comment "Guest -> internet"`,
    );
  }
  // Docker bridge traffic must not hit the default-drop forward policy.
  lines.push('    iifname "docker0" accept comment "Docker default bridge"');
  lines.push('    iifname "br-*" accept comment "Docker compose bridges"');
  lines.push("  }");
  lines.push("");
  // With one line there is nothing to choose, and replies can only leave one way.
  if (managed && wans.length > 1) {
    for (const [chain, wan] of new Map((config.steering ?? []).flatMap((s) => { const to = /^goto (.+);$/.exec(send(s)); return to ? [[to[1], s.wan === "best" ? wans[0].portId : s.wan]] : []; })))
      lines.push(`  chain ${chain} {`, `    ct mark set ${lineMark(wan)} meta mark set ${lineMark(wan)} accept;`, "  }", "");
    lines.push("  chain lines {", "    type filter hook prerouting priority -150; policy accept;");
    for (const wan of wans) lines.push(`    iifname "${wan.interfaceName}" ct state new ct mark set ${lineMark(wan.portId)};`);
    for (const id of protectedNets)
      lines.push(`    iifname "${id}" meta nfproto ipv4 meta mark set 0x08000000 accept;`);
    for (const s of config.steering ?? []) {
      lines.push(`    iifname "${s.from}" ct state new${bound(s)}${portMatch(s)} ${send(s)}`);
    }
    // A line rule chosen for its network comes first.
    for (const m of config.mappings ?? []) lines.push(`    iifname "${behind(m.to)}" ip saddr ${m.to} ct state new ct mark set ${lineMark(m.wan)} meta mark set ${lineMark(m.wan)} accept;`);
    lines.push(`    iifname != ${oneOf(wans)} meta mark set ct mark and ${LINE_MASK};`, "  }", "");
    // A connection stays on the line it began on. Its address changes with the line, so moving it would cut it off.
    lines.push("  chain lines_keep {", "    type filter hook postrouting priority 90; policy accept;");
    for (const wan of wans) lines.push(`    oifname "${wan.interfaceName}" ct state new ct mark and ${LINE_MASK} == 0 ct mark set ct mark or ${lineMark(wan.portId)};`);
    lines.push("  }", "");
    if (config.steering?.length) {
      // Opened connections go on from the gateway's own address on their network. They keep to the same lines.
      lines.push("  chain lines_opened {", "    type route hook output priority -150; policy accept;");
      for (const s of config.steering)
        lines.push(`    ip saddr ${own(find(s.from).subnet)} ct state new${bound(s)}${portMatch(s)} ${send(s)}`);
      lines.push(`    ip saddr { ${[...new Set(config.steering.map((s) => own(find(s.from).subnet)))].join(", ")} } ct mark and ${LINE_MASK} != 0 meta mark set ct mark and ${LINE_MASK};`, "  }", "");
      const only = config.steering.filter((s) => s.only);
      if (only.length) {
        lines.push("  chain lines_only {", "    type filter hook postrouting priority 90; policy accept;");
        for (const s of only)
          lines.push(`    oifname ${oneOf(wans.filter((w) => w.portId !== s.wan))} ip saddr ${own(find(s.from).subnet)}${bound(s)}${portMatch(s)} drop;`);
        lines.push("  }", "");
      }
    }
  }
  lines.push("  chain output {");
  lines.push("    type filter hook output priority 0; policy accept;");
  protect();
  lines.push("  }");
  lines.push("}");
  lines.push("");
  lines.push("table ip hotelgw_nat {");
  // Block before Docker and DNAT, including packets for an existing translation.
  const blocked = (config.forwards ?? []).filter((f) => f.off);
  if (blocked.length) {
    lines.push("  chain blocked_vips {", "    type filter hook prerouting priority -120; policy accept;");
    for (const f of blocked)
      lines.push(`    iifname "${lineOf(f)}" ${f.address ? "ip daddr " + f.address : "fib daddr type local"} ${f.protocol} dport ${f.port} counter drop;`);
    lines.push("  }");
  }
  if (config.forwards?.length || config.mappings?.length) {
    lines.push("  chain prerouting {");
    // Before Docker's own published ports, which use -100.
    lines.push("    type nat hook prerouting priority -110;");
    for (const m of config.mappings ?? [])
      for (const [protocol, ports] of opened(m)) lines.push(`    iifname "${lineOf(m)}" ip daddr ${m.address}${from(m)} ${protocol} dport ${ports} dnat to ${m.to};`);
    for (const f of (config.forwards ?? []).filter((entry) => !entry.off))
      lines.push(
        `    iifname "${lineOf(f)}" ${f.address ? "ip daddr " + f.address : "fib daddr type local"}${from(f)} ${f.protocol} dport ${f.port} dnat to ${f.to}:${f.toPort};`,
      );
    lines.push("  }");
  }
  lines.push("  chain postrouting {");
  lines.push("    type nat hook postrouting priority 100;");
  for (const m of config.mappings ?? []) lines.push(`    oifname "${m.wan}" ip saddr ${m.to} snat to ${m.address};`);
  for (const n of config.nat ?? []) {
    // Explicit SNAT keeps the same conntrack translation when the egress NIC changes.
    if (n.wan === "relay") continue; // The relay service translates only after it owns the tunnel.
    const out = n.wan === "routed" ? oneOf(wans) : `"${n.wan}"`;
    lines.push(`    oifname ${out} ip saddr ${find(n.from).subnet} snat to ${n.address};`);
  }
  // These keep their own addresses. The provider's router has to know the way back.
  if (managed) for (const n of inside) if (!n.nat) for (const wan of wans) lines.push(`    oifname "${wan.interfaceName}" ip saddr ${n.subnet} accept;`);
  for (const wanPort of wans) lines.push(`    oifname "${wanPort.interfaceName}" masquerade;`);
  lines.push("  }");
  lines.push("}");
  lines.push("");

  return lines.join("\n");
}
