import { createHash } from "node:crypto";
import { gatewayOf, INNER_NET, INNER_PORT, OPENED_MARK, OPENER_PORT, POLICY_MARK, PRIVATE, TLS_PORTS } from "./address.js";
import { approvable, holdable } from "./holds.js";
import type { Network } from "./networks.js";
import { inspects, type Policy, type Standard } from "./policy.js";
import { locks } from "./safesearch.js";

const guarded = (p: Policy) => p.autoIsolate || p.threats !== "off";
/** Watches for a device that claims the gateway's own address. In a table of its own, because it is another kind of traffic. */
export function arpRuleset(networks: Network[], policy: Policy): string {
  const nets = guarded(policy) ? networks.filter(holdable) : [];
  return ["table arp hotelgw_arp {}", "delete table arp hotelgw_arp;", ...(nets.length ? [
    "table arp hotelgw_arp {", "  set claims {", "    type ifname . ether_addr; flags dynamic,timeout; size 1024; timeout 5m;", "  }",
    "  chain claims {", "    type filter hook input priority 0; policy accept;",
    ...nets.map((n) => `    iifname "${n.id}" arp saddr ip ${gatewayOf(n.subnet)} update @claims { iifname . arp saddr ether } drop`),
    "  }", "}"] : []), ""].join("\n");
}

/** Marks a connection the engine has finished with. Bit 31 is unused by portal-service's SITE_MARK. */
export const DONE_MARK = "0x80000000";
const quoted = (names: string[]) => `{ ${names.map((n) => `"${n}"`).join(", ")} }`;

/** Hub rules can narrow access or count traffic. No rule can bypass
 * property ACLs. Only numeric set indexes are interpolated as names. */
function fleetRules(groups: Standard["firewall"], networks: Network[], wans: string[]) {
  if (!groups?.length) return [];
  const lines: string[] = [], inbound: string[] = [], outbound: string[] = [];
  const zones = {
    guest: networks.filter(n => n.role === "HOTSPOT").map(n => n.id),
    hotel: networks.filter(n => ["CORPORATE", "LAN", "IPTV", "PMS", "VLAN_TRUNK"].includes(n.role)).map(n => n.id),
    wan: wans,
  };
  groups.forEach((group, i) => {
    lines.push(`  set fleet_${i} { type ipv4_addr; flags interval; auto-merge; elements = { ${group.addresses.join(", ")} }; }`);
    const revision = createHash("sha256").update(JSON.stringify(group)).digest("hex").slice(0,16);
    group.rules.forEach((rule, j) => {
      const interfaces = zones[rule.zone];
      if (!interfaces.length) return;
      const fromWan = rule.zone === "wan";
      const protocol = rule.protocol === "any" ? "" : " meta l4proto " + rule.protocol;
      const port = rule.port ? (fromWan ? " ct original proto-dst " : " th dport ") + rule.port : "";
      // Inbound applies to new forwarded connections only, after DNAT.
      // Outbound runs ahead of the transparent proxy, excluding the gateway itself.
      const match = fromWan ? "ct state new ip saddr" : "fib daddr type != local ip daddr";
      const verdict = rule.action === "drop" ? " drop" : "";
      (fromWan ? inbound : outbound).push(`    iifname ${quoted(interfaces)} ${match} @fleet_${i}${protocol}${port} counter${verdict} comment "fleet ${i}.${j} ${revision}"`);
    });
  });
  if (inbound.length) lines.push("  chain fleet_in {", "    type filter hook forward priority -24; policy accept;", ...inbound, "  }");
  if (outbound.length) lines.push("  chain fleet_out {", "    type filter hook prerouting priority -153; policy accept;", ...outbound, "  }");
  return lines;
}

/** Missing rules are visible even if the surrounding security table survived. */
export function missingFleetRules(table: string, groups: Standard["firewall"], networks: Network[], wans: string[]) {
  if (!groups?.length) return false;
  const markers = new Set(table.match(/comment "fleet [0-9]+\.[0-9]+ [a-f0-9]{16}"/g));
  return fleetRules(groups, networks, wans).some(line => {
    const pos = line.indexOf('comment "fleet ');
    return pos >= 0 && !markers.has(line.slice(pos));
  });
}

export function nftRuleset({ firewall, networks, wans, queues, policy, isolated, blocked = [], listed = { block: [], watch: [] }, admitted = [], banned = [] }: {
  firewall?: Standard["firewall"];
  networks: Network[]; wans: string[]; queues: number; policy: Policy;
  /** Without a time, until a person lets it back in. */
  isolated: { mac: string; seconds: number | null }[];
  admitted?: { network:string; mac:string; seconds:number | null }[]; banned?: { ip: string; seconds: number }[];
  /** Address blocks of the chosen countries. */
  blocked?: string[];
  /** Addresses on the hotel's lists. */
  listed?: { block: string[]; watch: string[] };
}): string {
  const lines = [
    "table inet hotelgw_security {}",
    "delete table inet hotelgw_security;",
    "table inet hotelgw_security {",
    ...fleetRules(firewall, networks, wans),
    "  set isolated {",
    "    type ether_addr; flags timeout;",
    ...(isolated.length ? [`    elements = { ${isolated.map((d) => d.mac + (d.seconds === null ? "" : ` timeout ${d.seconds}s`)).join(", ")} }`] : []),
    "  }",
    "  chain isolate {",
    "    type filter hook forward priority -20; policy accept;",
    "    ether saddr @isolated drop",
    "  }",
  ];
  const all = networks.map((n) => n.id), held = networks.filter(holdable).map((n) => n.id), doors = networks.filter((n) => approvable(n) && policy.approve.includes(n.id)).map((n) => n.id);
  if (held.length)
    lines.push(
      // The console and the TV server are here too. It may still ask for an address, so staff can see it.
      "  chain isolate_in {", "    type filter hook input priority -20; policy accept;",
      "    udp dport 67 accept", `    iifname ${quoted(held)} ether saddr @isolated drop`, "  }",
    );
  if (doors.length) {
    const unknown = `iifname ${quoted(doors)} iifname . ether saddr != @admitted`;
    // Enforce independently of the bounded observation set, even when full.
    const wait = [`    ${unknown} update @newcomers { iifname . ether saddr }`, `    ${unknown} drop`];
    const grants = admitted.filter(d => doors.includes(d.network)).map(d =>
      `"${d.network}" . ${d.mac}${d.seconds === null ? "" : " timeout " + d.seconds + "s"}`);
    lines.push(
      "  set admitted {", "    type ifname . ether_addr; flags timeout;", ...(grants.length ? [`    elements = { ${grants.join(", ")} }`] : []), "  }",
      "  set newcomers {", "    type ifname . ether_addr; flags dynamic,timeout; size 4096; timeout 10m;", "  }",
      "  chain door {", "    type filter hook forward priority -21; policy accept;", ...wait, "  }",
      "  chain door_in {", "    type filter hook input priority -21; policy accept;",
      wait[0], `    ${unknown} udp dport 67 accept`, wait[1], "  }",
    );
  }
  const givers = networks.filter((n) => holdable(n) && !n.otherDhcp).map((n) => n.id);
  if (guarded(policy) && givers.length)
    lines.push(
      // Only the gateway gives out addresses. A second one sends every device it answers through itself.
      "  set givers {", "    type ifname . ether_addr . ipv4_addr; flags dynamic,timeout; size 1024; timeout 5m;", "  }",
      "  chain givers {", "    type filter hook prerouting priority -152; policy accept;",
      `    iifname ${quoted(givers)} udp sport 67 udp dport 68 update @givers { iifname . ether saddr . ip saddr } drop`, "  }",
    );
  if (guarded(policy) && held.length)
    lines.push(
      // Only the gateway leads to the internet. Speakers and hubs also announce themselves, but with a lifetime of zero: no router.
      "  set routers {", "    type ifname . ether_addr; flags dynamic,timeout; size 1024; timeout 5m;", "  }",
      "  chain routers {", "    type filter hook prerouting priority -152; policy accept;",
      `    iifname ${quoted(held)} icmpv6 type nd-router-advert @th,48,16 != 0 update @routers { iifname . ether saddr } drop`, "  }",
    );
  if (policy.visitors === "block" && wans.length)
    lines.push(
      "  set banned {", "    type ipv4_addr; flags timeout; size 65535;", ...(banned.length ? [`    elements = { ${banned.map((b) => `${b.ip} timeout ${b.seconds}s`).join(", ")} }`] : []), "  }",
      "  counter banned_in {}",
      "  chain banned {", "    type filter hook prerouting priority -148; policy accept;",
      // New visits only, so the hotel's own calls to that address still get their answers.
      `    iifname ${quoted(wans)} ct state new ip saddr @banned counter name banned_in drop`, "  }",
    );
  const guests = networks.filter((n) => n.role === "HOTSPOT").map((n) => n.id);
  const decoys = networks.filter((n) => policy.decoys[n.id]);
  const [four, six] = [false, true].map((v6) => (all: string[]) => all.filter((a) => a.includes(":") === v6));
  const blocks = (name: string, all: string[]) => [[name, "ipv4_addr", four(all)] as const, [name + "_six", "ipv6_addr", six(all)] as const].flatMap(([id, type, list]) =>
    list.length || type === "ipv4_addr" ? [`  set ${id} {`, `    type ${type}; flags interval; auto-merge;`, ...(list.length ? [`    elements = { ${list.join(", ")} }`] : []), "  }"] : []);
  if (blocked.length && wans.length)
    lines.push(
      ...blocks("countries", blocked),
      "  counter country_in {}", "  counter country_out {}",
      "  chain countries {",
      // Before SSL inspection takes a connection over (-140). The gateway's own connections still get their replies.
      "    type filter hook prerouting priority -148; policy accept;",
      `    iifname ${quoted(wans)} ct state new ip saddr @countries counter name country_in drop`,
      ...(all.length ? [`    iifname ${quoted(all)} ip daddr @countries counter name country_out drop`] : []),
      // Nothing comes in over IPv6, so only the way out needs a rule.
      ...(all.length && six(blocked).length ? [`    iifname ${quoted(all)} ip6 daddr @countries_six counter name country_out drop`] : []),
      "  }",
    );
  const kinds = (["block", "watch"] as const).filter((k) => listed[k].length), sixes = kinds.filter((k) => six(listed[k]).length);
  if (kinds.length && all.length && wans.length)
    lines.push(
      ...kinds.flatMap((k) => blocks("listed_" + k, listed[k])),
      ...(sixes.length ? ["  set listed_six {", "    type ifname . ether_addr . ipv6_addr . inet_service; flags dynamic,timeout; size 4096; timeout 5m;", "  }"] : []),
      "  set listed_hits {", "    type ether_addr . ipv4_addr . ipv4_addr . inet_service; flags dynamic,timeout; size 4096; timeout 5m;", "  }", "  counter listed_in {}",
      "  chain listed {", "    type filter hook prerouting priority -147; policy accept;",
      ...(listed.block.length ? [`    iifname ${quoted(wans)} ct state new ip saddr @listed_block counter name listed_in drop`] : []),
      ...kinds.flatMap((k) => [`    iifname ${quoted(all)} ip daddr @listed_${k} update @listed_hits { ether saddr . ip saddr . ip daddr . th dport }${k === "block" ? " drop" : ""}`]),
      ...sixes.map((k) => `    iifname ${quoted(all)} ip6 daddr @listed_${k}_six update @listed_six { iifname . ether saddr . ip6 daddr . th dport }${k === "block" ? " drop" : ""}`),
      "  }",
    );
  const { flood } = policy;
  if (flood.mode !== "off" && all.length && wans.length) {
    const drop = flood.mode === "block" ? " drop" : "";
    lines.push(
      "  set device_rate {", "    type ether_addr; flags dynamic,timeout; size 16384; timeout 10s;", "  }",
      "  set visitor_rate {", "    type ipv4_addr; flags dynamic,timeout; size 65535; timeout 10s;", "  }",
      "  set flood_hits {", "    type ether_addr . ipv4_addr; flags dynamic,timeout; size 1024; timeout 5m;", "  }",
      "  set flood_six {", "    type ifname . ether_addr; flags dynamic,timeout; size 1024; timeout 5m;", "  }",
      "  counter flood_in {}", "  counter odd_packets {}",
      "  chain flood {", "    type filter hook prerouting priority -147; policy accept;",
      // No honest device sends these. Scanners do, to learn what answers.
      ...["& (fin|syn) == (fin|syn)", "& (syn|rst) == (syn|rst)", "& (fin|syn|rst|psh|ack|urg) == 0"].map((flags) => `    tcp flags ${flags} counter name odd_packets${drop}`),
      `    iifname ${quoted(wans)} ct state new update @visitor_rate { ip saddr limit rate over ${flood.visitor}/second burst ${flood.visitor * 2} packets } counter name flood_in${drop}`,
      // One limit for a device, whichever kind of address it uses.
      ...[["ipv4", "@flood_hits { ether saddr . ip saddr }"], ["ipv6", "@flood_six { iifname . ether saddr }"]].map(([kind, hit]) =>
        `    iifname ${quoted(all)} meta nfproto ${kind} ct state new update @device_rate { ether saddr limit rate over ${flood.device}/second burst ${flood.device * 2} packets } update ${hit}${drop}`),
      "  }",
    );
  }
  if (decoys.length)
    lines.push(
      "  set decoy_hits {", "    type ether_addr . ipv4_addr . ipv4_addr . inet_service; flags dynamic,timeout; size 4096; timeout 5m;", "  }",
      "  chain decoys {",
      // Pings are answered, so a scan finds it. Nothing else of the gateway may answer there.
      "    type filter hook prerouting priority -149; policy accept;",
      ...decoys.flatMap((n) => [
        `    iifname "${n.id}" ip daddr ${policy.decoys[n.id]} meta l4proto { tcp, udp } update @decoy_hits { ether saddr . ip saddr . ip daddr . th dport } drop`,
        `    ip daddr ${policy.decoys[n.id]} meta l4proto != icmp drop`,
      ]),
      "  }",
    );
  if (locks(policy.safeSearch) && guests.length)
    lines.push(
      // Whatever DNS server a guest's device was given, the gateway answers.
      "  chain own_dns {", "    type nat hook prerouting priority -111; policy accept;",
      `    iifname ${quoted(guests)} meta l4proto { tcp, udp } th dport 53 redirect`, "  }",
      "  chain hidden_dns {", "    type filter hook forward priority -19; policy accept;",
      `    iifname ${quoted(guests)} meta l4proto { tcp, udp } th dport 853 reject`, "  }",
    );
  if (wans.length && networks.length && inspects(policy, networks.map((n) => n.id))) {
    const inside = quoted(networks.map((n) => n.id)), outside = quoted(wans);
    // `bypass` lets packets through when no engine is listening.
    const queue = `queue ${policy.onFailure === "continue" ? "flags bypass " : ""}to ${queues > 1 ? "0-" + (queues - 1) : "0"}`;
    const opened = networks.filter((n) => n.inner), ports = `{ ${TLS_PORTS.join(", ")} }`;
    if (opened.length)
      lines.push(
        "  chain open {",
        // After the internet line is chosen (-150) and before port forwarding.
        "    type filter hook prerouting priority -140; policy accept;",
        "    ether saddr @isolated accept",
        `    ip daddr { ${PRIVATE.join(", ")} } accept`,
        "    fib daddr type local accept",
        // With nothing listening this rule doesn't match, and the connection goes on closed.
        ...opened.map((n) => `    iifname "${n.id}" ip saddr ${n.subnet} tcp dport ${ports} tproxy ip to 127.0.0.1:${OPENER_PORT} meta mark set meta mark or ${OPENED_MARK} accept`),
        "  }",
        "  chain opened {",
        "    type filter hook input priority 10; policy accept;",
        `    iifname != "lo" accept`,
        `    ip saddr != ${INNER_NET} ip daddr != ${INNER_NET} accept`,
        `    ct mark and ${DONE_MARK} != 0 accept`,
        `    ct mark and ${POLICY_MARK.skip} != 0 accept`,
        `    tcp dport ${INNER_PORT} ${queue}`,
        `    tcp sport ${INNER_PORT} ${queue}`,
        "  }",
        "  chain opened_done {",
        "    type filter hook input priority 11; policy accept;",
        `    iifname "lo" meta mark and ${DONE_MARK} != 0 ct mark set ct mark or ${DONE_MARK}`,
        "  }",
      );
    // A policy that trusts what it lets through comes before everything the engine or an allow list would stop.
    lines.push("  chain inspect {", "    type filter hook forward priority 10; policy accept;", `    ct mark and ${POLICY_MARK.skip} != 0 accept`);
    if (opened.length) {
      const from = `iifname ${quoted(opened.map((n) => n.id))} oifname ${outside}`;
      // QUIC can't be opened. Browsers use ordinary HTTPS at once when it is refused.
      lines.push(`    ${from} udp dport 443 reject`);
      // Only IPv4 is opened, so a device that tries IPv6 is sent back to it at once.
      lines.push(`    ${from} meta nfproto ipv6 tcp dport ${ports} reject with tcp reset`);
      if (policy.onFailure === "stop") lines.push(`    ${from} ip daddr != { ${PRIVATE.join(", ")} } tcp dport ${ports} drop`);
    }
    for (const n of networks)
      if (policy.networks[n.id]?.mode === "allow")
        lines.push(
          `    iifname "${n.id}" oifname ${outside} tcp dport != { 53, 80, 443 } drop`,
          `    iifname "${n.id}" oifname ${outside} udp dport != { 53, 123, 443 } drop`,
          `    iifname "${n.id}" oifname ${outside} meta l4proto != { tcp, udp, icmp, icmpv6 } drop`,
        );
    lines.push(
      `    ct mark and ${DONE_MARK} != 0 accept`,
      `    iifname ${inside} oifname ${outside} ${queue}`,
      `    iifname ${outside} oifname ${inside} ${queue}`,
      `    ct mark and ${POLICY_MARK.inspect} != 0 ${queue}`,
      "  }",
      // Guests look names up at the gateway itself, so those never reach the forward hook.
      "  chain names {",
      "    type filter hook input priority 10; policy accept;",
      `    iifname ${inside} udp dport 53 ${queue}`,
      "  }",
      "  chain remember {",
      "    type filter hook forward priority 11; policy accept;",
      `    meta mark and ${DONE_MARK} != 0 ct mark set ct mark or ${DONE_MARK}`,
      "  }",
    );
  }
  return [...lines, "}", ""].join("\n");
}
