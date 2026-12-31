import type { Routing } from "./live-routing.js";
import { paths, transitPeers, multiFields, programs, uses } from "./transit.js";
import { z } from "zod";
import { dotted, numberOf, range } from "./ipv4.js";
import { MANAGEMENT_SUBNET, networks, type PortsConfig } from "./types.js";

const link = z.string().regex(/^(port[1-6]|vlan[1-9]\d{0,3})$/);
const asn = z
  .number()
  .int()
  .min(1)
  .max(4294967294)
  .refine((n) => n !== 23456 && n !== 65535);
const transit = {
  ...multiFields,
  peers: transitPeers,
  peer: z.ipv4().optional(),
  imports: z.array(z.cidrv4()).min(1).max(64).optional(),
};
const profile = z.discriminatedUnion("protocol", [
  z.strictObject({
    ...multiFields,
    protocol: z.literal("bgp"),
    peers: transitPeers,
    link,
    local: asn,
    remote: asn,
    peer: z.ipv4(),
    imports: z.array(z.cidrv4()).min(1).max(64),
    exports: z.array(link).max(32),
  }),
  z.strictObject({ ...transit, protocol: z.literal("ospf"), link, area: z.ipv4() }),
  z.strictObject({ ...transit, protocol: z.literal("rip"), link }),
  z.strictObject({ ...transit, protocol: z.literal("eigrp"), link, local: z.number().int().min(1).max(65535) }),
]);

/** Produces a review file only. The gateway's applied plan is authoritative.
 * Never execute a command from the browser or start a routing daemon here. */
type Exchange = NonNullable<Routing["redistribute"]>;
export function profileName(p: Routing, link: string) {
  return p.bfdAdaptive ? "AURORA-" + link : "AURORA";
}
export function bfdProfile(p: Routing) {
  const interval = p.bfdIntervalMs ?? 200;
  const profiles = p.bfdAdaptive ? paths(p).map((n) => profileName(p, n.link)) : ["AURORA"];
  return (
    "bfd\n" +
    profiles
      .map(
        (name) =>
          ` profile ${name}\n  receive-interval ${interval}\n  transmit-interval ${interval}\n  detect-multiplier 3\n exit\n`,
      )
      .join("") +
    "exit\n"
  );
}
type Candidate = { candidate?: string; error?: string; files?: { protocol: Routing["protocol"]; config: string }[] };
export function routingPreview(config: PortsConfig, input: unknown): Candidate {
  const parsed = profile.safeParse(input);
  if (!parsed.success) return { error: "Check routing profiles, AS numbers, slots and redistribution policies." };
  const p = parsed.data;
  if (p.protocol !== "bgp" && p.peers?.some((peer) => peer.remote !== undefined))
    return { error: "Peer AS overrides require BGP as the primary protocol." };
  if (p.bfdAdaptive && p.bfdIntervalMs !== 100) return { error: "Adaptive detection starts at 100 ms." };
  if (p.bfdIntervalMs && !p.bfd) return { error: "Enable BFD before setting an interval." };
  if (!p.additional?.length && !p.redistribute?.length && !p.fast && !p.bfd && !p.slots)
    return singlePreview(config, p, []);
  if (!p.peers || !p.imports || !p.peer)
    return { error: "Multiple protocols, BFD and fast timers require authenticated peers." };
  const all = programs(p as Routing);
  if (p.bfd && !all.some((row) => row.protocol === "bgp" || row.protocol === "ospf"))
    return { error: "BFD requires authenticated BGP or OSPF." };
  const files: NonNullable<Candidate["files"]> = [];
  const ownership: ReturnType<typeof range>[] = [];
  const seen = new Set<string>();
  for (const row of all) {
    if (seen.has(row.protocol)) return { error: "Choose each protocol only once." };
    seen.add(row.protocol);
    if (row.slots && (new Set(row.slots).size !== row.slots.length || row.slots.some((n) => n > p.peers!.length)))
      return { error: "Use unique peer slot numbers from the configured list." };
    for (const prefix of row.imports) {
      const block = range(prefix);
      if (ownership.some((n) => n.start <= block.end && block.start <= n.end))
        return { error: "Each imported network must belong to one protocol. Overlapping imports are blocked." };
      ownership.push(block);
    }
  }
  if (p.peers.some((_, i) => !all.some((row) => uses(row, i)))) return { error: "Assign every peer to a protocol." };
  const rules = p.redistribute ?? [];
  const edges = new Set<string>();
  const reaches = (a: string, b: string): boolean =>
    a === b || rules.some((rule) => rule.from === a && edges.has(a + "-" + rule.to) && reaches(rule.to, b));
  for (const rule of rules) {
    const from = all.find((s) => s.protocol === rule.from),
      to = all.find((s) => s.protocol === rule.to);
    if (
      !from ||
      !to ||
      rule.prefixes.some((n) => !from.imports.includes(n)) ||
      new Set(rule.prefixes).size !== rule.prefixes.length
    )
      return { error: "Redistribution requires enabled protocols and exact approved source prefixes." };
    const id = rule.from + "-" + rule.to;
    if (edges.has(id) || reaches(rule.to, rule.from))
      return { error: "Repeated or cyclic redistribution is blocked." };
    if (p.peers.some((_, i) => uses(from, i) && uses(to, i)))
      return { error: "Use separate peer slots for the source and destination of a redistribution rule." };
    edges.add(id);
  }
  for (const row of all) {
    const result = singlePreview(
      config,
      row,
      rules.filter((rule) => rule.to === row.protocol),
    );
    if (!result.candidate) return { error: result.error };
    files.push({ protocol: row.protocol, config: result.candidate });
  }
  return {
    candidate:
      (p.bfd ? "! bfdd\n" + bfdProfile(p as Routing) : "") +
      files.map((f) => "! " + f.protocol + "d\n" + f.config).join("\n"),
    files,
  };
}

function singlePreview(config: PortsConfig, input: unknown, rules: Exchange) {
  const parsed = profile.safeParse(input);
  if (!parsed.success) return { error: "Check the interface, protocol, AS numbers and IPv4 addresses." };
  const p = parsed.data;
  const nets = networks(config);
  const links = nets.filter((n) => n.role === "LAN" && !n.off);
  const net = links.find((n) => n.id === p.link);
  if (!net || (net.dhcp && net.pool))
    return { error: "Choose an active private transit LAN without an address pool." };
  const r = range(net.subnet);
  const router = dotted(r.start + 1);
  const lines = ["! Aurora routing candidate for " + net.id, "! No default route.", "!"];
  if (p.peer && (numberOf(p.peer) <= r.start + 1 || numberOf(p.peer) >= r.end))
    return { error: "Choose a different peer on the transit LAN." };
  const protectedNets = [
    ...nets.map((n) => n.subnet),
    ...(config.tunnels ?? []).flatMap((t) => t.networks),
    ...(config.vpn?.sites ?? []).flatMap((s) => s.networks),
    MANAGEMENT_SUBNET,
    "10.252.0.0/15",
    "127.0.0.0/8",
    "169.254.0.0/16",
    ...config.ports.flatMap((port) => (port.staticWan ? [port.staticWan.address] : [])),
    ...(config.routes ?? []).map((route) => route.destination),
    ...(config.vpn ? [config.vpn.subnet] : []),
  ].map(range);
  const neighbors = paths(p, net.subnet).filter((_, i) => uses(p, i));
  if (p.peers) {
    if (
      !p.imports ||
      p.peer !== p.peers[0].endpoint ||
      new Set(p.peers.map((k) => k.publicKey)).size !== p.peers.length ||
      new Set(p.peers.map((k) => k.endpoint)).size !== p.peers.length
    )
      return { error: "Provide unique keys and endpoints with the primary peer first." };
    const overlay = range("10.254.250.0/27");
    if (protectedNets.some((n) => n.start <= overlay.end && overlay.start <= n.end))
      return { error: "10.254.250.0/27 is reserved for authenticated transit." };
    protectedNets.push(overlay);
    for (const { key, link, local, port, peer } of neighbors) {
      if (config.vpn?.port === port || config.forwards?.some((f) => f.protocol === "udp" && f.port === port))
        return { error: "UDP " + port + " is needed by authenticated routing. Move the conflicting rule first." };
      if (
        !key ||
        numberOf(key.endpoint) <= r.start + 1 ||
        numberOf(key.endpoint) >= r.end ||
        (key.remote !== undefined &&
          p.protocol === "bgp" &&
          ((key.endpoint === p.peer && key.remote !== p.remote) ||
            key.remote === p.local ||
            !asn.safeParse(key.remote).success))
      )
        return { error: "Check each transit endpoint and external AS." };
      lines.push("! " + link + " " + local + "/30 to " + peer + " via " + key.endpoint + ":" + port);
    }
  }
  for (const cidr of new Set(p.imports ?? [])) {
    const block = range(cidr);
    if (
      !block.valid ||
      block.start !== block.value ||
      block.bits < 8 ||
      protectedNets.some((n) => n.start <= block.end && block.start <= n.end)
    )
      return {
        error: "Choose aligned import prefixes of /8 or narrower outside local, reserved and static networks.",
      };
  }
  const redistribute = rules.map(({ from, prefixes }) => {
    const name = "PASS_" + from.toUpperCase();
    lines.push(
      ...prefixes.map((n) => "ip prefix-list " + name + " permit " + n),
      "ip prefix-list " + name + " deny 0.0.0.0/0 le 32",
      "route-map " + name + " permit 10",
      " match ip address prefix-list " + name,
      "exit",
      "route-map " + name + " deny 20",
      "exit",
    );
    return " redistribute " + from + " route-map " + name;
  });
  if ((p.fast || p.bfd) && p.protocol === "ospf")
    for (const n of neighbors)
      lines.push(
        "interface " + n.link,
        ...(p.fast ? [" ip ospf hello-interval 1", " ip ospf dead-interval 4"] : []),
        ...(p.bfd ? [" ip ospf bfd", " ip ospf bfd profile " + profileName(p as Routing, n.link)] : []),
        "exit",
      );
  switch (p.protocol) {
    case "bgp": {
      const peer = numberOf(p.peer);
      if (peer <= r.start + 1 || peer >= r.end || p.local === p.remote)
        return { error: "Use an eBGP peer on the transit LAN with a different AS and address." };
      for (const cidr of new Set(p.imports)) {
        lines.push("ip prefix-list AURORA-IN permit " + cidr);
      }
      for (const rule of rules) for (const n of rule.prefixes) lines.push("ip prefix-list AURORA-OUT permit " + n);
      const exports: string[] = [];
      for (const id of new Set(p.exports)) {
        const other = links.find((n) => n.id === id && n.id !== net.id);
        if (!other) return { error: "Only other active private LANs can be advertised." };
        exports.push(other.subnet);
        lines.push("ip prefix-list AURORA-OUT permit " + other.subnet);
      }
      lines.push(
        "ip prefix-list AURORA-IN deny 0.0.0.0/0 le 32",
        "ip prefix-list AURORA-OUT deny 0.0.0.0/0 le 32",
        "router bgp " + p.local,
        " bgp router-id " + router,
        ...neighbors.flatMap(({ peer, key, link }) => [
          " neighbor " + peer + " remote-as " + (key?.remote ?? p.remote),
          ...(key
            ? [
                ...(p.bfd ? [" neighbor " + peer + " bfd profile " + profileName(p as Routing, link)] : []),
                " neighbor " + peer + (p.fast ? " timers 1 3" : " timers 3 9"),
                " neighbor " + peer + (p.fast ? " timers connect 1" : " timers connect 3"),
              ]
            : []),
        ]),
        " address-family ipv4 unicast",
        ...redistribute.map((line) => " " + line),
        ...neighbors.flatMap(({ peer, key }, i) => [
          "  neighbor " + peer + " activate",
          ...(key ? ["  neighbor " + peer + " weight " + (100 - i)] : []),
          "  neighbor " + peer + " prefix-list AURORA-IN in",
          "  neighbor " + peer + " prefix-list AURORA-OUT out",
          "  neighbor " + peer + " maximum-prefix " + new Set(p.imports).size,
        ]),
        ...exports.map((n) => "  network " + n),
        " exit-address-family",
      );
      break;
    }
    case "ospf":
      lines.push(
        "router ospf",
        " ospf router-id " + router,
        ...redistribute,
        ...neighbors.map((n) => " network " + n.subnet + " area " + p.area),
      );
      break;
    case "rip":
      lines.push(
        "router rip",
        " version 2",
        ...(p.fast ? [" timers basic 5 20 15"] : []),
        ...redistribute,
        ...neighbors.flatMap((n) => [" network " + n.link, " no passive-interface " + n.link]),
      );
      break;
    case "eigrp":
      lines.push("router eigrp " + p.local, ...neighbors.map((n) => " network " + n.subnet));
      break;
  }
  return { candidate: [...lines, "exit", "!"].join("\n") + "\n" };
}
