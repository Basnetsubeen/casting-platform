import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import type { CommandRunner } from "./apply.js";
import { saveTunnelKey, TunnelKeys, TUNNEL_KEYS } from "./ipsec.js";
import { forget, keep } from "./kept.js";
import { ipsecName, MANAGEMENT_SUBNET, networks, type PortsConfig } from "./types.js";

/** Read by FRR, which finds it at /etc/frr/frr.conf. */
export const ROUTING_CONF = "/etc/network-config-service/frr.conf";
/** OSPF's keys end after 16 characters. The symbols FRR gives a meaning are left out. */
export const ROUTING_SECRET = /^[A-Za-z0-9@$%^&*()_+=.,:;~<>/-]{8,16}$/;
export const saveRoutingKey = (typed?: string, path = TUNNEL_KEYS) => typed ? saveTunnelKey(typed, path) : (async () => { const secret = randomBytes(12).toString("base64url"); return { ...(await saveTunnelKey(secret, path)), secret }; })();

const number = (ip: string) => ip.split(".").reduce((v, n) => v * 256 + Number(n), 0), dotted = (n: number) => [24, 16, 8, 0].map((i) => (n >>> i) & 255).join(".");
/** What no neighbour may ever move: containers, the support tunnel, the link to the spare device and the management port. */
export const OURS = ["172.17.0.0/16", "172.18.0.0/15", "10.252.0.0/15", "169.254.213.0/30", MANAGEMENT_SUBNET];

/** This gateway's own address on a network, on an internet line with a fixed one, or on an IPsec link that has one. */
export function sideOf(c: PortsConfig, id: string): { link: string; address: string; subnet: string } | null {
  const n = networks(c).find((v) => v.id === id), wan = c.ports.find((p) => p.portId === id && p.role === "WAN" && p.staticWan);
  const link = c.tunnels?.find((t) => ipsecName(t.id) === id), text = n?.subnet ?? wan?.staticWan?.address ?? link?.inside;
  if (!text) return null;
  const [ip, bits] = text.split("/"), size = 2 ** (32 - Number(bits)), start = Math.floor(number(ip) / size) * size;
  return { link: wan?.interfaceName ?? id, address: n ? n.gateway ?? dotted(start + 1) : ip, subnet: dotted(start) + "/" + bits };
}
export const routingKeys = (c: PortsConfig) => [...(c.routing?.ospf ? [c.routing.ospf.key] : []), ...(c.routing?.bgp?.peers.flatMap((p) => p.key ?? []) ?? [])];

/** Settings for FRR. Null when the hotel shares no routes. */
export function frr(c: PortsConfig, keys: Record<string, string>): string | null {
  const r = c.routing;
  if (!r) return null;
  if (routingKeys(c).some((k) => !keys[k])) throw new Error("A key for another router is missing. Enter it again.");
  const inside = networks(c), subnet = (id: string) => inside.find((n) => n.id === id)!.subnet;
  const own = [...inside.map((n) => n.subnet), ...(c.vpn ? [c.vpn.subnet, ...c.vpn.sites.flatMap((s) => s.networks)] : []), ...(c.tunnels ?? []).flatMap((t) => [...t.networks, ...(t.inside ? [sideOf(c, ipsecName(t.id))!.subnet] : [])]), ...OURS];
  const id = sideOf(c, r.ospf?.networks[0] ?? r.bgp!.peers[0].network)!.address;
  const out = ["frr defaults traditional", "log syslog warnings", "service integrated-vtysh-config", "!"];
  // Ours first: a neighbour that offers a piece of a hotel network would otherwise win, because the smaller network is always preferred.
  [...new Set(own)].forEach((n, i) => out.push(`ip prefix-list HEARD seq ${i + 1} deny ${n}${n.endsWith("/32") ? "" : " le 32"}`));
  r.accept.forEach((n, i) => out.push(`ip prefix-list HEARD seq ${1000 + i} permit ${n}${n.endsWith("/32") ? "" : " le 32"}`));
  out.push("ip prefix-list HEARD seq 9999 deny any");
  r.share.forEach((n, i) => out.push(`ip prefix-list TOLD seq ${i + 1} permit ${subnet(n)}`));
  out.push("ip prefix-list TOLD seq 9999 deny any", "!", "route-map HEARD permit 10", " match ip address prefix-list HEARD", "exit", "route-map TOLD permit 10", " match ip address prefix-list TOLD", "exit", "!",
    // OSPF has no way to refuse a route when it is heard, so it is refused before it reaches the kernel.
    "ip protocol ospf route-map HEARD", "ip protocol bgp route-map HEARD", "!");
  if (r.ospf) {
    for (const n of r.ospf.networks) out.push(`interface ${n}`, ` ip ospf area ${r.ospf.area}`, " ip ospf authentication message-digest", ` ip ospf message-digest-key 1 md5 ${keys[r.ospf.key]}`, " no ip ospf passive",
      // A link has two ends, and the other firewall may count its packet size differently.
      ...(n.startsWith("ipsec") ? [" ip ospf network point-to-point", " ip ospf mtu-ignore"] : []), "exit");
    // Nothing may be passed on into a stub area, so there the shared networks are the area's own. Nobody on them is listened to.
    const { area, kind } = r.ospf, stub = kind === "stub";
    if (stub) for (const n of r.share) if (!r.ospf.networks.includes(n)) out.push(`interface ${n}`, ` ip ospf area ${area}`, "exit");
    out.push("router ospf", ` ospf router-id ${id}`, " passive-interface default", ...(kind ? [` area ${area} ${kind}`] : []), ...(stub ? [] : [" redistribute connected metric-type 1 route-map TOLD"]), "exit", "!");
  }
  if (r.bgp) {
    out.push(`router bgp ${r.bgp.as}`, ` bgp router-id ${id}`, " no bgp default ipv4-unicast");
    for (const p of r.bgp.peers) out.push(` neighbor ${p.address} remote-as ${p.as}`, ` neighbor ${p.address} description ${p.name}`, ` neighbor ${p.address} timers 10 30`, ` neighbor ${p.address} timers connect 10`, ...(p.key ? [` neighbor ${p.address} password ${keys[p.key]}`] : []));
    out.push(" address-family ipv4 unicast", ...r.share.map((n) => `  network ${subnet(n)}`));
    for (const p of r.bgp.peers) out.push(`  neighbor ${p.address} activate`, `  neighbor ${p.address} route-map HEARD in`, `  neighbor ${p.address} route-map TOLD out`, `  neighbor ${p.address} maximum-prefix 2000 restart 10`);
    out.push(" exit-address-family", "exit", "!");
  }
  return out.join("\n") + "\n";
}

/** True when the settings changed. */
export async function writeRouting(c: PortsConfig, conf = ROUTING_CONF, keys = TUNNEL_KEYS): Promise<boolean> {
  const want = frr(c, c.routing ? await TunnelKeys(keys) : {});
  const have = await fs.readFile(conf, "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw e; });
  if (have === want) return false;
  if (want === null) await forget(conf); else await keep(conf, want);
  return true;
}

/** `routes` stops at 200, `total` doesn't. `used` is false for a route the hotel refused or has a better one for. */
export type RoutingState = { neighbours: { kind: "ospf" | "bgp"; address: string; up: boolean; seconds: number | null; routes: number | null }[]; routes: { to: string; via: string; kind: "ospf" | "bgp"; used: boolean }[]; total: number };
type Json = Record<string, unknown>;
export function parseRouting(ospf: string, bgp: string, table: string): RoutingState {
  const read = (t: string) => (t.trim() ? JSON.parse(t) : {}) as Json;
  const near = Object.values((read(ospf).neighbors ?? {}) as Record<string, Json[]>).flat().map((n) => ({
    kind: "ospf" as const, address: String(n.ifaceAddress ?? n.address ?? ""), up: /^(Full|2-Way)/.test(String(n.nbrState ?? n.state)), seconds: typeof n.upTimeInMsec === "number" ? Math.floor(n.upTimeInMsec / 1000) : null, routes: null }));
  const far = Object.entries((read(bgp).peers ?? {}) as Record<string, Json>).map(([address, p]) => ({
    kind: "bgp" as const, address, up: p.state === "Established", seconds: p.state === "Established" ? Math.floor(Number(p.peerUptimeMsec ?? 0) / 1000) : null, routes: p.state === "Established" ? Number(p.pfxRcd ?? 0) : null }));
  const routes = Object.entries(read(table) as Record<string, Json[]>).flatMap(([to, all]) => all.filter((r) => r.protocol === "ospf" || r.protocol === "bgp")
    .map((r) => ({ to, kind: r.protocol as "ospf" | "bgp", used: !!r.installed, hop: ((r.nexthops ?? []) as Json[]).find((h) => h.ip)?.ip })).filter((r) => r.hop).map(({ hop, ...r }) => ({ ...r, via: String(hop) })));
  return { neighbours: [...near, ...far], routes: routes.slice(0, 200), total: routes.length };
}
/** Null when it could not be read. */
export async function routing(runner: CommandRunner, c: PortsConfig): Promise<RoutingState | null> {
  if (!c.routing) return { neighbours: [], routes: [], total: 0 };
  const ask = (command: string) => runner.run("vtysh", ["-c", command]).then((r) => r.stdout);
  try {
    return parseRouting(c.routing.ospf ? await ask("show ip ospf neighbor json") : "", c.routing.bgp ? await ask("show bgp ipv4 unicast summary json") : "", await ask("show ip route json"));
  } catch { return null; }
}
