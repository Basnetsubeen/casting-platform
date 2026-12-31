import { isDeepStrictEqual } from "node:util";
import { APPS_PORT, networks, USB_PORT, type PortConfig, type PortsConfig, type VlanNetwork } from "./types.js";

type Settings = Pick<VlanNetwork, "name" | "subnet" | "internet" | "access" | "gateway" | "also" | "limit" | "known" | "ports" | "pool" | "qos" | "preAuthHttps" | "preAuthSites" | "off" | "signIn" | "nat" | "dhcp" | "relay">;
type Net = { id: string; name: string; kind: string; vlan?: number; port: string; settings: Settings };
const ROLE: Record<string, string> = { HOTSPOT: "Guest Wi-Fi", CORPORATE: "Staff network", IPTV: "TV network", PMS: "Property system", LAN: "Private network" };
const KIND: Record<string, string> = { HOTSPOT: "guest network", CORPORATE: "staff network", IPTV: "TV network", PMS: "property system network", LAN: "private network" };
const BECOMES: Record<string, string> = { WAN: "an internet line", VLAN_TRUNK: "a port for VLANs", SPARE: "unused", MGMT: "the management port", PAIR: "the cable to the spare device" };
const quoted = (v: string) => "“" + v + "”";
const same = isDeepStrictEqual;
const portNo = (p: PortConfig) => p.portId === USB_PORT ? "USB" : "port " + p.portId.slice(4);

/** Every hotel network with the name staff see, matching cms/app/lib/gateway.ts. */
const nets = (d: PortsConfig): Net[] => networks(d).map((n) => {
  const port = d.ports.find((p) => n.id.startsWith("vlan") ? p.tags?.some((t) => "vlan" + t.id === n.id) : p.interfaceName === n.id)!;
  const tag = port.tags?.find((t) => "vlan" + t.id === n.id);
  return { id: n.id, port: port.portId, vlan: tag?.id, kind: port.portId === APPS_PORT ? "container network" : KIND[n.role], settings: tag ?? (port as Settings), name: (tag ?? port).name || (tag ? (n.role === "HOTSPOT" ? "Guest network" : ROLE[n.role]) + " " + tag.id : ROLE[n.role]) };
});
export const networkNames = (d: PortsConfig) => new Map(nets(d).map((n) => [n.id, n.name]));
const lineName = (p: PortConfig) => p.name || "Internet";
const list = (v?: string[]) => v?.join(", ") || "none";
const count = (n: number, one: string) => n + " " + one + (n === 1 ? "" : one.endsWith("s") ? "es" : "s");

function dhcp(now: Settings["pool"], was?: Settings["pool"]) {
  if (same(now, was)) return [];
  if (!now) return ["DHCP off"];
  const range = now.start === was?.start && now.end === was?.end ? [] : ["DHCP " + now.start + " – " + now.end];
  const more = [
    ...(same(now.options, was?.options) ? [] : [now.options?.length ? count(now.options.length, "DHCP option") : "no DHCP options"]),
    ...(same(now.reserved, was?.reserved) ? [] : [now.reserved?.length ? count(now.reserved.length, "reserved address") : "no reserved addresses"]),
  ];
  const rest = was && (now.lease !== was.lease || now.domain !== was.domain || !same(now.dns, was.dns)) ? ["DHCP settings"] : [];
  return [...range, ...more, ...rest];
}
const sockets = (ids: string[]) => (ids.length === 1 ? "port " : "ports ") + ids.map((v) => v.slice(4)).join(", ").replace(/, ([^,]+)$/, " and $1");
function changed(now: Net, was: Net) {
  const a = now.settings, b = was.settings;
  return [
    ...(now.name === was.name ? [] : ["name was " + was.name]), ...(now.kind === was.kind ? [] : ["now a " + now.kind]),
    ...(a.subnet === b.subnet ? [] : ["network " + b.subnet + " → " + a.subnet]), ...(now.port === was.port ? [] : ["moves to port " + now.port.slice(4)]),
    ...(a.gateway === b.gateway ? [] : ["gateway address " + (a.gateway ?? "back to the first one")]),
    ...(same(a.also, b.also) ? [] : [a.also ? "also answers on " + list(a.also) : "answers on its gateway address only"]),
    ...(same(a.ports ?? [], b.ports ?? []) ? [] : [a.ports?.length ? "also on " + sockets(a.ports) : "no other sockets"]),
    ...(same(a.limit, b.limit) ? [] : [a.limit ? "speed limit " + a.limit.downKbps / 1000 + " / " + a.limit.upKbps / 1000 + " Mbps" : "no speed limit"]),
    ...(!!a.known === !!b.known ? [] : [a.known ? "only known devices may connect" : "any device may connect"]),
    ...(!!a.off === !!b.off ? [] : ["network turned " + (a.off ? "off" : "on")]),
    ...((a.signIn ?? true) === (b.signIn ?? true) ? [] : [a.signIn === false ? "sign-in page off, everyone goes straight online" : "sign-in page on"]),
    ...((a.nat ?? true) === (b.nat ?? true) ? [] : ["NAT " + (a.nat === false ? "off" : "on")]),
    ...(same(a.relay, b.relay) ? [] : [a.relay ? "Relay DHCP to " + a.relay.join(", ") : "Stop DHCP relay"]),
    ...((a.dhcp ?? true) === (b.dhcp ?? true) ? [] : ["DHCP " + (a.dhcp === false ? "off" : "on")]),
    ...(!!a.internet === !!b.internet ? [] : ["internet " + (a.internet ? "on" : "off")]), ...(!!a.access === !!b.access ? [] : ["access points and switches here " + (a.access ? "may" : "may no longer") + " ask who to let in"]), ...dhcp(a.pool, b.pool),
    ...(same(a.qos, b.qos) ? [] : [a.qos ? "speed budget " + a.qos.downKbps / 1000 + " / " + a.qos.upKbps / 1000 + " Mbps" : "no speed budget"]),
    ...(same(a.preAuthSites, b.preAuthSites) && same(a.preAuthHttps, b.preAuthHttps) ? [] : ["open before sign-in: " + list([...(a.preAuthSites ?? []), ...(a.preAuthHttps ?? [])])]),
  ];
}
function line(p: PortConfig, was?: PortConfig) {
  return [
    ...(same([p.staticWan, p.pppoe], [was?.staticWan, was?.pppoe]) ? [] : [p.staticWan ? "address " + p.staticWan.address : !p.pppoe ? "address from the provider" : "PPPoE as " + p.pppoe.user + (p.pppoe.vlan ? " on VLAN " + p.pppoe.vlan : "") + (was?.pppoe && was.pppoe.key !== p.pppoe.key ? ", new password" : "")]),
    ...(same(p.uplink, was?.uplink) ? [] : [p.uplink ? "priority " + p.uplink.tier : "no line check"]),
  ];
}

/** Items matched by key. The same items in another order are one line, because order decides between policies. */
function listed<T extends object>(one: string, many: string, was: T[] | undefined, now: T[] | undefined, label: (v: T, i: number) => string, text: (v: T) => string, note?: (v: T, w: T) => string) {
  const tag = (all: T[] = []) => { const seen = new Map<string, number>(); return all.map((v, i) => { const l = label(v, i), key = "name" in v && v.name ? l : JSON.stringify(v), n = seen.get(key) ?? 0; seen.set(key, n + 1); return { v, l, key: key + "#" + n }; }); };
  const a = tag(was), b = tag(now), out: string[] = [];
  for (const x of b) {
    const y = a.find((v) => v.key === x.key);
    if (!y) out.push("Add " + one + " " + x.l + text(x.v));
    else if (!same(x.v, y.v)) out.push("Change " + one + " " + x.l + (note?.(x.v, y.v) ?? text(x.v)));
  }
  for (const y of a) if (!b.some((v) => v.key === y.key)) out.push("Remove " + one + " " + y.l);
  const kept = (l: typeof a, o: typeof a) => l.filter((x) => o.some((y) => y.key === x.key)).map((x) => x.key);
  if (!same(kept(a, b), kept(b, a))) out.push("Change the order of " + many);
  return out;
}

/** One plain line for each change, for the review before applying and for the change history. Never includes keys. */
export function describeChanges(was: PortsConfig, now: PortsConfig): string[] {
  const before = nets(was), after = nets(now), out: string[] = [];
  const place = (n: Net) => " (" + (n.port === APPS_PORT ? "inside this device" : n.vlan === undefined ? "port " + n.port.slice(4) : "VLAN " + n.vlan) + ", " + n.settings.subnet + ")";
  const lines = now.ports.filter((p) => p.role === "WAN");
  const named = (id: string) => after.find((n) => n.id === id)?.name ?? before.find((n) => n.id === id)?.name ?? (id.startsWith("zone:") ? id.slice(5) : id === "vpn" ? "everyone on the VPN" : id.startsWith("vpn:") ? id.slice(4) : id.startsWith("ipsec") ? [...(now.tunnels ?? []), ...(was.tunnels ?? [])].find((t) => "ipsec" + t.id === id)?.name ?? id : lines.find((p) => p.interfaceName === id || p.portId === id) ? "internet" : id);
  const ports = (v: { tcp?: string[]; udp?: string[]; ping?: boolean }) => [...(v.tcp ?? []).map((p) => "TCP " + p), ...(v.udp ?? []).map((p) => "UDP " + p), ...(v.ping ? ["ping"] : [])];
  // The gateway doesn't know the hotel's time zone, so the end says which clock it means.
  const ends = (v: { when?: string; until?: number }) => (v.when ? ", " + v.when + " only" : "") + (v.until ? ", until " + new Date(v.until).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "");
  const service = (r: { protocol?: string; service?: string; port?: number; portEnd?: number }) => r.protocol === "group" ? ", " + r.service : !r.protocol || r.protocol === "any" ? "" : ", " + r.protocol.toUpperCase() + (r.port ? " " + r.port + (r.portEnd ? "–" + r.portEnd : "") : "");

  now.ports.forEach((p) => {
    const o = was.ports.find((v) => v.portId === p.portId), roleChanged = p.role !== o?.role;
    if (p.portId === USB_PORT && !o) out.push("Add backup internet over USB. Address from the provider" + (p.uplink ? ", priority " + p.uplink.tier : ""));
    else if (roleChanged && BECOMES[p.role] && p.portId !== APPS_PORT) { const extra = p.role === "WAN" ? line(p) : []; out.push("Port " + p.portId.slice(4) + " becomes " + BECOMES[p.role] + (extra.length ? ". " + (extra.join(", ")[0].toUpperCase() + extra.join(", ").slice(1)) : "")); }
    else if (p.role === "WAN" && !same(p, o)) out.push("Change " + lineName(p) + " (" + portNo(p) + "): " + ([...(lineName(p) === lineName(o!) ? [] : ["name was " + lineName(o!)]), ...line(p, o)].join(", ") || "settings"));
    for (const n of after.filter((v) => v.port === p.portId)) {
      const m = before.find((v) => v.id === n.id);
      if (!m) { const { subnet, pool, internet } = n.settings, d = [...changed(n, { ...n, settings: { subnet, pool, internet } as Net["settings"] }), ...(n.settings.relay ? ["Relay DHCP to " + n.settings.relay.join(", ")] : dhcp(pool))]; out.push("Add " + n.kind + " " + n.name + place(n) + (d.length ? ". " + d.join(", ") : "")); }
      else { const c = changed(n, m); if (c.length) out.push("Change " + n.name + ": " + c.join(", ")); }
    }
    for (const n of before.filter((v) => v.port === p.portId && !after.some((x) => x.id === v.id))) out.push("Remove " + n.name + place(n));
    if (p.native !== o?.native) out.push(p.native === undefined ? "Devices on port " + p.portId.slice(4) + " need a VLAN number again" : quoted(after.find((n) => n.vlan === p.native)?.name ?? "") + ": devices on port " + p.portId.slice(4) + " need no VLAN number");
    if (!same(p.bond, o?.bond)) {
      const all = [p.portId, ...(p.bond?.with ?? [])].map((v) => v.slice(4)).sort();
      out.push(p.bond ? "Join ports " + all.slice(0, -1).join(", ") + " and " + all.at(-1) + " as one link (" + (p.bond.mode === "LACP" ? "LACP" : "one at a time") + ")" : "Port " + p.portId.slice(4) + " is no longer joined with another port");
    }
    if (!roleChanged && !same(p, o) && ["MGMT", "SPARE", "PAIR", "VLAN_TRUNK"].includes(p.role) && p.name !== o!.name) out.push("Rename port " + p.portId.slice(4) + (p.name ? " to " + p.name : ""));
  });
  if (!now.ports.some((p) => p.portId === APPS_PORT)) for (const n of before.filter((v) => v.port === APPS_PORT)) out.push("Remove " + n.name + place(n));
  if (was.ports.some((p) => p.portId === USB_PORT) && !now.ports.some((p) => p.portId === USB_PORT)) out.push("Remove backup internet over USB");
  out.push(
    ...listed("route", "routes", was.routes, now.routes, (r) => (r.name ? quoted(r.name) + " to " : "") + r.destination, (r) => (r.block ? ": blocked" : " through " + r.gateway) + (r.off ? ", switched off" : "")),
    ...listed("zone", "zones", was.zones, now.zones, (z) => quoted(z.name), (z) => ": " + list(z.networks.map(named))),
    ...listed("service group", "service groups", was.services, now.services, (s) => quoted(s.name), (s) => ": " + list(ports(s))),
    ...listed("hours", "hours", was.schedules, now.schedules, (s) => quoted(s.name), (s) => ": " + (s.days.length === 7 ? "every day" : [...s.days].sort().map((d) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d]).join(", ")) + (s.from === s.to ? ", all day" : " " + s.from + "–" + s.to)),
    ...listed("policy", "policies", was.rules, now.rules, (r, i) => (r.name ? quoted(r.name) : String(i + 1)), (r) => ": " + (r.off ? "off" : (r.action === "accept" ? "allow " : "block ") + named(r.from) + (r.sourceList ? " (" + r.sourceList + ")" : "") + " → " + named(r.to) + (r.destinationList ? " (" + r.destinationList + ")" : "") + service(r) + ends(r) + (r.log ? ", lists what it matches" : "") + (r.protection === "inspect" ? ", inspected" : r.protection ? ", not inspected" : ""))),
    ...listed("address list", "address lists", was.addressLists, now.addressLists, (l) => quoted(l.name), (l) => ": " + list([...l.entries, ...(l.six ?? []), ...(l.hosts ?? [])])),
    ...listed("source address", "source addresses", was.nat, now.nat, (n) => quoted(n.name), (n) => ": " + named(n.from) + (n.wan === "relay" ? " uses the encrypted relay on both lines, with no direct fallback" : " leaves as " + n.address + (n.wan === "routed" ? " on all lines (provider-routed)" : ""))),
    ...listed("one-to-one address", "one-to-one addresses", was.mappings, now.mappings, (m) => quoted(m.name), (m) => {
      const open = ports(m);
      return ": " + m.to + " is " + m.address + " on the internet, " + (!open.length ? "nothing open from outside" : list(open) + " " + (m.sourceList ? "only from list " + m.sourceList : m.sources?.length ? "only from " + list(m.sources) : "open to the whole internet"));
    }),
    ...listed("line rule", "line rules", was.steering, now.steering, (r) => quoted(r.name), (r) => ": " + named(r.from) + (r.destinationList ? " to " + r.destinationList : r.sites ? " to " + (r.sites.length > 3 ? r.sites.length + " websites" : list(r.sites)) : "") + service(r) + " uses " + (r.wan === "best" ? "the best line for calls" : now.ports.find((p) => p.portId === r.wan)?.name || "Internet (" + (r.wan === USB_PORT ? "USB" : "port " + r.wan.slice(4)) + ")") + (r.only ? " only" : "")),
    ...listed("port forward", "port forwards", was.forwards, now.forwards, (f) => quoted(f.name), (f) => ": " + (f.off ? "off, " : "") + (f.address ? f.address + " " : "") + f.protocol.toUpperCase() + " " + f.port + (f.portEnd ? "–" + f.portEnd : "") + " → " + (f.targetNetwork ? named(f.targetNetwork) + " " : "") + f.to + (f.portEnd ? "" : ":" + f.toPort) + ", " + (f.sourceList ? "only from list " + f.sourceList : f.sources?.length ? "only from " + list(f.sources) : "open to the whole internet") + ends(f)),
  );
  if (!same(now.vpn, was.vpn)) {
    if (!now.vpn) out.push("Turn the VPN off and remove every profile");
    else {
      if (!was.vpn) out.push("Turn the VPN on (port " + now.vpn.port + ")");
      else if (was.vpn.port !== now.vpn.port || was.vpn.subnet !== now.vpn.subnet) out.push("Change the VPN: port " + now.vpn.port + ", addresses " + now.vpn.subnet);
      const reach = (v: { access: string[] }) => ": reaches " + list(v.access.map(named)), key = (v: { publicKey: string; access: string[] }, w: { publicKey: string }) => (v.publicKey === w.publicKey ? reach(v) : ": new key");
      out.push(...listed("VPN profile", "VPN profiles", was.vpn?.staff, now.vpn.staff, (v) => quoted(v.name), reach, key), ...listed("linked site", "linked sites", was.vpn?.sites, now.vpn.sites, (v) => quoted(v.name), (v) => ": " + list(v.networks), (v, w) => (v.publicKey === w.publicKey ? ": " + list(v.networks) : ": new key")));
    }
  }
  const link = (t: NonNullable<PortsConfig["tunnels"]>[number]) => ": " + (t.remote ? "with " + t.remote : "they connect to us") + (t.networks.length ? ", their networks " + list(t.networks) : "") + (t.inside ? ", our address on it " + t.inside : "") + ", reaches " + list(t.access.map(named));
  out.push(...listed("IPsec link", "IPsec links", was.tunnels, now.tunnels, (t) => quoted(t.name), link, (t, w) => link(t) + (t.key === w.key ? "" : ", new key")));
  if (!same(now.routing, was.routing)) {
    const r = now.routing, w = was.routing;
    if (!r) out.push("Stop swapping routes with other routers");
    else {
      if (!same(r.ospf, w?.ospf)) out.push(r.ospf ? "OSPF: " + (r.ospf.kind === "stub" ? "stub " : r.ospf.kind === "nssa" ? "NSSA " : "") + "area " + r.ospf.area + " on " + list(r.ospf.networks.map(named)) + (w?.ospf && w.ospf.key !== r.ospf.key ? ", new key" : "") : "OSPF off");
      if (r.bgp?.as !== w?.bgp?.as) out.push(r.bgp ? "BGP: this hotel is AS " + r.bgp.as : "BGP off");
      out.push(...listed("BGP router", "BGP routers", w?.bgp?.peers, r.bgp?.peers, (p) => quoted(p.name), (p) => ": " + p.address + ", AS " + p.as + " on " + named(p.network) + (p.key ? "" : ", without a key"), (p, o) => ": " + p.address + ", AS " + p.as + " on " + named(p.network) + (p.key === o.key ? "" : p.key ? ", new key" : ", without a key")));
      if (!same(r.share, w?.share ?? [])) out.push("Networks other routers hear about: " + list(r.share.map(named)));
      if (!same(r.accept, w?.accept ?? [])) out.push("Networks other routers may tell us about: " + list(r.accept));
    }
  }
  if (!same(now.ipv6, was.ipv6)) {
    const s = now.ipv6;
    out.push(!s ? "IPv6 off" : (was.ipv6 ? "Change IPv6: " : "IPv6 on for ") + list(s.networks.map((n) => named(n.network))) + " through " + lineName(now.ports.find((p) => p.portId === s.wan)!) + (s.static ? ", block " + s.static.prefix : ""));
  }
  if (!same(now.multicast, was.multicast)) {
    const m = now.multicast;
    out.push(!m ? "TV multicast off" : "TV multicast: ask on " + list(m.networks.map(named)) + (m.from ? ". Pass " + count(m.channels!.length, "channel range") + " from " + named(m.from) + (m.sources ? ", sent by " + list(m.sources) : "") : ""));
  }
  if (!same(now.guestDns?.servers ?? [], was.guestDns?.servers ?? [])) out.push("Guest name servers: " + (now.guestDns?.servers?.join(", ") || "the internet line’s own"));
  out.push(...listed("hotel name", "hotel names", was.guestDns?.names, now.guestDns?.names, (n) => n.name, (n) => " → " + n.address));
  return out;
}
