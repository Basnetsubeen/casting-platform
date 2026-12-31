import { paths, programs, uses, linksFor } from "../transit.js";
import { sixLink } from "../ipv6.js";
import { behind, forwardTag, hostLists, hostSet, kinds, pairs, tagOf, type Rule } from "../objects.js";
import { bridged, trunkDevice } from "../bonds.js";
import { dotted, numberOf, range } from "../plan.js";
import { ipsecName, limited, LINE_MASK, lineMark, MANAGEMENT_SUBNET, nameSet, networks, OPENED_MARK, PROTECTION_MARK, REFUSE_SIX, VPN_INTERFACE, type HotelNetwork, type PortsConfig, type Service, type ZoneConfig } from "../types.js";
import { sideOf } from "../routing.js";

const portMatch = ({ protocol = "any", port, portEnd }: Partial<Service>) =>
  protocol === "any" ? "" : ` ${protocol} dport ${port}${portEnd ? "-" + portEnd : ""}`;
/** A policy's services, each for a rule of its own. A group's ports are one set. */
const matches = (config: PortsConfig, rule: Rule) =>
  kinds(config, rule).map(({ protocol, ports }) => (!protocol ? "" : protocol === "icmp" ? " icmp type echo-request" : ` ${protocol} dport ${rule.protocol === "group" ? `{ ${ports.join(", ")} }` : ports[0]}`));
const SEEN = "type ipv4_addr . ipv4_addr . inet_proto . inet_service; flags dynamic,timeout; timeout 1d;";
const NOTE = "{ ip saddr . ip daddr . meta l4proto . th dport counter };";
const oneOf = (ports: { interfaceName: string }[]) => `{ ${ports.map((p) => `"${p.interfaceName}"`).join(", ")} }`;

/** IPv6 in chains of its own. There is no address translation, so nothing from the internet may begin a connection, and what IPv4 closes is closed here too. */
function sixRules(config: PortsConfig, wans: { interfaceName: string }[], guests: { interfaceName: string }[], verdict: (i: number, rule: Rule) => string): string[] {
  const six = config.ipv6!, link = sixLink(config), wan = `"${link}"`, has = (id: string) => six.networks.some((n) => n.network === id);
  const nets = oneOf(six.networks.map((n) => ({ interfaceName: n.network }))), strangers = guests.filter((g) => has(g.interfaceName));
  const failover = wans.length > 1;
  const policies = (config.rules ?? []).flatMap((rule, i) => {
    if (rule.off || rule.sourceList) return [];
    const listed = config.addressLists?.find((l) => l.name === rule.destinationList);
    return [...new Set(pairs(config, rule).filter((p) => !p.to && has(p.from)).map((p) => p.from))].flatMap((from) =>
      (rule.destinationList ? [...(listed?.six?.length ? [` ip6 daddr { ${listed.six.join(", ")} }`] : []), ...(listed?.hosts?.length ? [" ip6 daddr @" + hostSet(listed.hosts) + "_six"] : [])] : [""]).flatMap((target) =>
        matches(config, rule).map((service) => `    iifname "${from}" oifname ${wan}${target}${service.replace("icmp type", "icmpv6 type")}${verdict(i, rule)}`)));
  });
  return [
    "  chain six_in {",
    `    icmpv6 type { nd-neighbor-solicit, nd-neighbor-advert } ip6 hoplimit 255 accept;`,
    `    iifname ${nets} icmpv6 type nd-router-solicit ip6 hoplimit 255 accept;`,
    `    iifname ${nets} icmpv6 type echo-request limit rate 50/second accept;`,
    ...(six.static ? [] : [`    iifname ${wan} icmpv6 type nd-router-advert ip6 hoplimit 255 accept;`, `    iifname ${wan} ip6 saddr fe80::/10 udp sport 547 udp dport 546 accept;`]),
    // The staff console, SSH and names answer over IPv4 only.
    "    drop;",
    "  }",
    "",
    // Devices that are turned away use IPv4 straight away. uplinks.ts empties this while the line works.
    ...(failover ? ["  chain six_line {", ...REFUSE_SIX.map((r) => `    ${r};`), "  }", ""] : []),
    "  chain six {",
    ...(failover ? ["    jump six_line;"] : []),
    `    iifname ${nets} fib saddr . iif oif missing drop;`,
    // The PPPoE header leaves 1492 bytes, and these packets never reach the rule for IPv4.
    ...(link.startsWith("pppoe") ? ["iifname", "oifname"].map((way) => `    ${way} ${wan} tcp flags syn / syn,rst tcp option maxseg size > 1432 tcp option maxseg size set 1432;`) : []),
    ...REFUSE_SIX.map((r) => `    iifname ${nets} oifname != ${wan} ${r};`),
    "    ct state established,related accept;",
    ...(strangers.length ? [`    iifname ${oneOf(strangers)} ct state new add @six_sources { ether saddr limit rate over 200/second burst 1000 packets } drop;`] : []),
    ...policies,
    `    iifname ${nets} oifname ${wan} accept;`,
    "    drop;",
    "  }",
    "",
  ];
}

/** People and sister hotels reach only the networks ticked for them. Staff-network access includes the console. */
function vpnRules(c: PortsConfig, find: (id: string) => HotelNetwork): string[] {
  const { vpn, tunnels = [] } = c, site = (via: string) => (p: { networks: string[]; access: string[] }) => ({ via, at: `{ ${p.networks.join(", ")} }`, access: p.access, site: true });
  const peers = [
    ...(vpn?.staff ?? []).map((p) => ({ via: VPN_INTERFACE, at: p.address, access: p.access, site: false })),
    ...(vpn?.sites ?? []).map(site(VPN_INTERFACE)),
    ...tunnels.map((t) => site(ipsecName(t.id))({ ...t, networks: behind(c, t) })),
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
  const own = ({ subnet, gateway }: HotelNetwork) => {
    if (gateway) return gateway;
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
  if (managed) for (const { set } of hostLists(config)) lines.push(`  set ${set} { type ipv4_addr; flags timeout; timeout 1h; size 4096; }`, ...(config.ipv6 ? [`  set ${set}_six { type ipv6_addr; flags timeout; timeout 1h; size 4096; }`] : []));
  const six = managed ? config.ipv6 : undefined, sixOn = (id: string) => !!six?.networks.some((n) => n.network === id);
  if (six) lines.push("  set six_sources { type ether_addr; size 65535; flags dynamic,timeout; timeout 1m; }");
  // Which services a policy that opens everything is used for, so the console can offer to limit it to those. Only new connections get this far.
  const wide = (rule: NonNullable<PortsConfig["rules"]>[number]) => managed && !rule.off && rule.action === "accept" && rule.protocol === "any" && !rule.sourceList && !rule.destinationList && pairs(config, rule).some((p) => p.to);
  const timed = (v: { when?: string; until?: number }) => managed && !!(v.when || v.until);
  /** Filled by objects.ts, and refreshed while it counts. Until then an allow is closed and a block holds. */
  const onlyWhen = (what: string, ports: string[]) => lines.push(`  set ${what}_on { type ifname; flags timeout;${ports.length ? ` elements = { ${ports.map((p) => `"${p}"`).join(", ")} }` : ""} }`);
  for (const [i, rule] of (config.rules ?? []).entries()) {
    if (rule.off) continue;
    if (timed(rule)) onlyWhen("policy_" + i, rule.action === "drop" ? [...new Set(pairs(config, rule).map((p) => p.from))] : []);
    if (managed && rule.log) lines.push(`  set policy_${i}_seen { ${SEEN} size 512; }`);
    if (wide(rule)) lines.push(`  set policy_${i}_uses { type inet_proto . inet_service; size 1024; flags dynamic; }`, `  set policy_${i}_other { type inet_proto; size 256; flags dynamic; }`);
  }
  for (const [i, f] of (config.forwards ?? []).entries()) if (!f.off && timed(f)) onlyWhen("forward_" + i, []);
  // What hotel networks tried between themselves and no policy allows. Never what a guest did.
  const hotel = managed ? inside.filter((n) => n.role !== "HOTSPOT").map((n) => ({ interfaceName: n.id })) : [];
  if (hotel.length > 1) lines.push(`  set refused { ${SEEN} size 1024; }`);
  const marked = (rule: Rule) => "0x" + (Number(tagOf(config, rule)) + Number(rule.protection ? PROTECTION_MARK[rule.protection] : 0)).toString(16).padStart(8, "0");
  const verdict = (i: number, rule: Rule) => `${timed(rule) ? ` iifname @policy_${i}_on` : ""} counter ${rule.action === "accept" ? `ct mark set ct mark or ${marked(rule)} accept` : "drop"} comment "policy ${i}";`;
  const some = (addresses: string[], listed?: string) => (listed ? `{ ${addresses.join(", ")} }` : addresses[0]);
  /** Where one pair goes: its addresses and its names each need a rule of their own. A list with neither matches nothing. */
  const targets = (p: ReturnType<typeof pairs>[number], listed?: string) =>
    [...(p.targets.length ? [" ip daddr " + some(p.targets, listed)] : []), ...(p.hosts ? [" ip daddr @" + p.hosts] : []), ...(listed ? [] : p.targets.length ? [] : [""])];
  if (six) lines.push(...sixRules(config, wans, guests, verdict));
  /** Before anything else, so a device nobody listed gets no address either. */
  const strangers = () => { for (const n of inside) if (n.known && n.pool?.reserved) lines.push(`    iifname "${n.id}" ether saddr != { ${n.pool.reserved.map((d) => d.mac).join(", ")} } drop comment "Known devices only";`); };
  lines.push("  chain input {");
  lines.push("    type filter hook input priority 0; policy drop;");
  const dark = (way: string) => { if (managed) for (const n of inside) if (n.off) lines.push(`    ${way} "${n.id}" drop comment "Network is off";`); };
  dark("iifname");
  strangers();
  if (indexedGuests) {
    lines.push("    iifname @guest_if ip saddr 0.0.0.0 udp dport 67 accept;");
    lines.push("    iifname @guest_if iifname . ip saddr != @guest_prefix counter drop;");
  } else if (managed)
    for (const guest of guests) {
      lines.push(`    iifname "${guest.interfaceName}" ip saddr 0.0.0.0 udp dport 67 accept`);
      lines.push(`    iifname "${guest.interfaceName}" ip saddr != ${guest.subnet} drop`);
      // The portal keeps the first address for itself in its speed limits, wherever the gateway is.
      if (find(guest.interfaceName).gateway) lines.push(`    iifname "${guest.interfaceName}" ip saddr ${dotted(range(guest.subnet!).start + 1)} drop`);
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
  if (six) lines.push("    meta nfproto ipv6 jump six_in;");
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
    for (const id of config.routing?.ospf?.networks ?? []) lines.push(`    iifname "${id}" ip saddr ${sideOf(config, id)!.subnet} ip protocol 89 accept comment "OSPF";`);
    for (const p of config.routing?.bgp?.peers ?? []) lines.push(`    iifname "${sideOf(config, p.network)!.link}" ip saddr ${p.address} tcp dport 179 accept comment "BGP";`);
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
      if (rule.off) continue;
      for (const p of pairs(config, rule)) if (!p.to) for (const target of targets(p, rule.destinationList))
        for (const match of matches(config, rule)) lines.push(`    iifname "${p.from}" ip saddr ${some(p.sources, rule.sourceList)}${target}${match}${verdict(i, rule)}`);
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
  strangers();
  // Docker has the kernel show the firewall what only passes between sockets of one network.
  for (const p of config.ports) if (bridged(p)) lines.push(`    iifname "${trunkDevice(p)}" oifname "${trunkDevice(p)}" accept comment "Between sockets of one network";`);
  for (const n of inside)
    if (n.limit) {
      // An eighth of a second may pass at once, or one slow answer would halve the speed.
      const over = (kbps: number) => `limit rate over ${Math.round(kbps / 8)} kbytes/second burst ${Math.max(256, Math.ceil(kbps / 64))} kbytes drop comment "Speed limit";`;
      lines.push(`    iifname "${n.id}" oifname ${oneOf(wans)} ${over(n.limit.upKbps)}`, `    iifname ${oneOf(wans)} oifname "${n.id}" ${over(n.limit.downKbps)}`);
    }
  lines.push('    iifname "wg-support" drop;', '    oifname "wg-support" drop;');
  if (indexedGuests) {
    lines.push("    iifname @guest_if meta nfproto ipv6 drop;");
    lines.push("    iifname @guest_if iifname . ip saddr != @guest_prefix counter drop;");
    lines.push("    iifname @guest_if oifname @guest_if iifname . oifname != @guest_local counter drop;");
  } else if (managed) {
    for (const guest of guests) {
      if (!sixOn(guest.interfaceName)) lines.push(`    iifname "${guest.interfaceName}" meta nfproto ipv6 drop;`);
      lines.push(`    iifname "${guest.interfaceName}" ip saddr != ${guest.subnet} drop;`);
      for (const other of guests)
        if (other !== guest)
          lines.push(`    iifname "${guest.interfaceName}" oifname "${other.interfaceName}" drop;`);
    }
  }
  // No direct ISP fallback, even for established sessions during relay maintenance.
  for (const id of protectedNets)
    lines.push(`    iifname "${id}" oifname ${oneOf(wans)} counter drop comment "Relay required";`);
  if (six) lines.push(`    iifname ${oneOf([...six.networks.map((n) => n.network), sixLink(config)].map((interfaceName) => ({ interfaceName })))} meta nfproto ipv6 goto six;`);
  // Encryption leaves less room in each packet. Both ends hear the smaller size when they connect.
  if (config.tunnels?.length) for (const way of ["iifname", "oifname"]) lines.push(`    ${way} "ipsec*" tcp flags syn / syn,rst tcp option maxseg size set 1360;`);
  // A link that carries whatever is routed there could otherwise bring packets that claim to come from the hotel.
  if (config.tunnels?.some((t) => t.inside)) lines.push(`    iifname "ipsec*" ip saddr { ${inside.map((n) => n.subnet).join(", ")} } drop;`);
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
      // Only an explicit LAN-to-transit policy can reach learned networks.
      if (config.dynamic && !rule.destinationList)
        for (const p of pairs(config, rule)) if (p.to === config.dynamic.link && find(p.from)?.role === "LAN" && (rule.action === "drop" || config.dynamic.forwardFrom?.includes(p.from)))
          for (const row of programs(config.dynamic)) for (const prefix of row.imports) for (const path of linksFor(row)) for (const service of matches(config, rule))
            lines.push(`    iifname "${p.from}" oifname "${path.link}" ip saddr ${some(p.sources, rule.sourceList)} ip daddr ${prefix}${service}${verdict(i, rule).replace('"policy', '"routed policy')}`);
      const on = timed(rule) ? ` iifname @policy_${i}_on` : "";
      for (const p of pairs(config, rule)) for (const target of targets(p, rule.destinationList)) {
        // An internet policy covers every line.
        for (const out of p.to ? [p.to] : exits(p.from)) {
          const match = `    iifname "${p.from}" oifname "${out}" ip saddr ${some(p.sources, rule.sourceList)}${target}`;
          if (wide(rule)) lines.push(`${match}${on} meta l4proto { tcp, udp } add @policy_${i}_uses { meta l4proto . th dport };`, `${match}${on} meta l4proto != { tcp, udp } add @policy_${i}_other { meta l4proto };`);
          for (const service of matches(config, rule)) {
            if (rule.log) lines.push(`${match}${service}${on} meta l4proto { tcp, udp } update @policy_${i}_seen ${NOTE}`);
            lines.push(match + service + verdict(i, rule));
          }
        }
      }
    }
    for (const [i, f] of (config.forwards ?? []).entries())
      if (!f.off)
        lines.push(
          `    iifname "${lineOf(f)}"${timed(f) ? ` iifname @forward_${i}_on` : ""} oifname "${behind(f.to)}"${from(f)} ip daddr ${f.to} ${portMatch({ ...f, port: f.toPort }).trim()} ct status dnat counter ct mark set ct mark or ${forwardTag(config, f)} accept comment "forward ${i}";`,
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
  if (hotel.length > 1) lines.push(`    iifname ${oneOf(hotel)} oifname ${oneOf(hotel)} ct state new meta l4proto { tcp, udp } update @refused ${NOTE}`);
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
        lines.push(`    ip saddr ${own(find(s.from))} ct state new${bound(s)}${portMatch(s)} ${send(s)}`);
      lines.push(`    ip saddr { ${[...new Set(config.steering.map((s) => own(find(s.from))))].join(", ")} } ct mark and ${LINE_MASK} != 0 meta mark set ct mark and ${LINE_MASK};`, "  }", "");
      const only = config.steering.filter((s) => s.only);
      if (only.length) {
        lines.push("  chain lines_only {", "    type filter hook postrouting priority 90; policy accept;");
        for (const s of only)
          lines.push(`    oifname ${oneOf(wans.filter((w) => w.portId !== s.wan))} ip saddr ${own(find(s.from))}${bound(s)}${portMatch(s)} drop;`);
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
  // One that is switched off never closes a port that something else still uses.
  const overlaps = (f: { port: number; portEnd?: number }, a: number, b = a) => a <= (f.portEnd ?? f.port) && b >= f.port;
  const used = (f: NonNullable<PortsConfig["forwards"]>[number]) =>
    config.forwards!.some((o) => !o.off && lineOf(o) === lineOf(f) && o.protocol === f.protocol && overlaps(f, o.port, o.portEnd)) ||
    (config.mappings ?? []).some((m) => lineOf(m) === lineOf(f) && m[f.protocol]?.some((p) => { const [a, b] = p.split("-").map(Number); return overlaps(f, a, b); }));
  const blocked = (config.forwards ?? []).filter((f) => f.off && !used(f));
  if (blocked.length) {
    lines.push("  chain blocked_vips {", "    type filter hook prerouting priority -120; policy accept;");
    for (const f of blocked)
      lines.push(`    iifname "${lineOf(f)}" ${f.address ? "ip daddr " + f.address : "fib daddr type local"}${portMatch(f)} counter drop;`);
    lines.push("  }");
  }
  if (config.forwards?.length || config.mappings?.length) {
    lines.push("  chain prerouting {");
    // Before Docker's own published ports, which use -100.
    lines.push("    type nat hook prerouting priority -110;");
    for (const m of config.mappings ?? [])
      for (const [protocol, ports] of opened(m)) lines.push(`    iifname "${lineOf(m)}" ip daddr ${m.address}${from(m)} ${protocol} dport ${ports} dnat to ${m.to};`);
    for (const f of config.forwards ?? [])
      if (!f.off)
        lines.push(
          `    iifname "${lineOf(f)}" ${f.address ? "ip daddr " + f.address : "fib daddr type local"}${from(f)}${portMatch(f)} dnat to ${f.to}${f.portEnd ? "" : ":" + f.toPort};`,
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
