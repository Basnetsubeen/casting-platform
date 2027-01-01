// Mirrors network-config-service/src/types.ts. The gateway checks every change; this only helps staff write one.
export const ROLES = {
  WAN: "Internet", HOTSPOT: "Guest Wi-Fi", CORPORATE: "Staff network", LAN: "Private network", IPTV: "TV network",
  PMS: "Property system", VLAN_TRUNK: "Shared (VLANs)", MGMT: "Management port", PAIR: "Spare device", SPARE: "Unused",
} as const;
export type Role = keyof typeof ROLES;
export type Pool = {
  start: string; end: string; lease: number; dns?: string[]; domain?: string;
  options?: { code: number; value: string }[]; reserved?: { name: string; mac: string; address: string }[];
};
/** Settings a network has whether it owns a port or shares one. */
export type NetSettings = {
  name?: string; subnet?: string; internet?: boolean; access?: boolean; pool?: Pool;
  /** Switched off, with its settings kept. */
  off?: boolean;
  /** Only ever false: no sign-in page, own addresses kept on the internet lines, no addresses given out. */
  signIn?: false; nat?: false; dhcp?: false; relay?: string[];
  /** This device's own address here, which devices use as their gateway. Left out means the first one. */
  gateway?: string;
  /** More addresses this device answers on here, inside the same range. */
  also?: string[];
  /** What the whole network may use of the internet lines. Guests have `qos` instead. */
  limit?: { downKbps: number; upKbps: number };
  /** Only devices with a reserved address may connect. */
  known?: boolean;
  qos?: { downKbps: number; upKbps: number; priorityKbps: number }; preAuthHttps?: string[]; preAuthSites?: string[];
};
export type Tag = NetSettings & { id: number; subnet: string; service?: "GUEST" | "LAN";
  /** Unused ports that belong to this network. Devices on them need no VLAN number. */
  ports?: string[] };
export type Port = NetSettings & {
  portId: string; interfaceName: string; role: Role; mode: "ACCESS" | "TRUNK"; vlanIds: number[]; tags?: Tag[];
  /** Unused ports that work as one link with this shared port. */
  bond?: { with: string[]; mode: "LACP" | "BACKUP" };
  /** The VLAN that devices on this shared port get when they send no VLAN number. */
  native?: number;
  uplink?: { target: string; port: number; weight: number; tier: number; maxMs?: number; maxJitter?: number; maxLoss?: number };
  staticWan?: { address: string; gateway: string; dns: string[] };
  /** `key` only names the password, which stays on the gateway. */
  pppoe?: { user: string; key: string; dns: string[]; vlan?: number; service?: string };
};
export type Service = { protocol: "tcp" | "udp" | "any"; port?: number; portEnd?: number };
/** `group` is a service group, named by `service`. `when` names hours, and `until` is when the policy ends by itself. */
export type Rule = Omit<Service, "protocol"> & { protocol: Service["protocol"] | "group"; service?: string; when?: string; until?: number; log?: boolean; protection?: "inspect" | "skip"; name?: string; off?: boolean; from: string; to: string; sourceList?: string; destinationList?: string; action: "accept" | "drop" };
export type ServiceGroup = { name: string; tcp?: string[]; udp?: string[]; ping?: boolean };
/** Days are 0 (Sunday) to 6. */
export type Hours = { name: string; days: number[]; from: string; to: string; timeZone: string };
export type Forward = { name: string; off?: boolean; until?: number; protocol: "tcp" | "udp"; port: number; portEnd?: number; to: string; toPort: number; targetNetwork?: string; sourceList?: string; sources?: string[]; wan?: string; address?: string };
/** One device with a public address of its own. */
export type Mapping = { name: string; wan: string; address: string; to: string; tcp?: string[]; udp?: string[]; sourceList?: string; sources?: string[] };
export type LineRule = Partial<Service> & { name: string; from: string; destinationList?: string; sites?: string[]; wan: string; only?: boolean };
export type Vpn = {
  port: number; subnet: string;
  staff: { name: string; publicKey: string; address: string; access: string[] }[];
  sites: { name: string; publicKey: string; endpoint?: string; networks: string[]; access: string[] }[];
};
/** An IPsec link to another maker's firewall. `key` only names the shared key. */
export type Tunnel = { id: number; name: string; remote?: string; theirId?: string; ourId?: string; key: string; inside?: string; networks: string[]; access: string[] };
export type Plan = {
  version: 2; ports: Port[];
  guestDns?: { servers?: string[]; names?: { name: string; address: string }[] };
  /** `hosts` are names on the internet, which only policies to the internet can use. */
  addressLists?: { name: string; entries: string[]; six?: string[]; hosts?: string[] }[];
  /** Several networks, services or hours under one name. A policy names a zone as "zone:Name". */
  zones?: { name: string; networks: string[] }[]; services?: ServiceGroup[]; schedules?: Hours[];
  dynamic?: {
    protocol: string; link: string; peer: string; imports: string[];
    slots?: number[]; fast?: boolean; bfd?: boolean; bfdAdaptive?: boolean; bfdIntervalMs?: 100 | 200;
    additional?: {
      protocol: string; slots?: number[]; imports: string[];
      local?: number; remote?: number; area?: string; exports?: string[];
    }[];
    redistribute?: { from: string; to: string; prefixes: string[] }[];
    peers?: { endpoint: string; publicKey: string; remote?: number }[];
    forwardFrom?: string[]; local?: number; remote?: number; area?: string; exports?: string[];
  };
  /** `portId` is a port, or a VLAN network such as "vlan100". */
  /** With `block` there is no router and no network: what goes there is dropped. */
  routes: { name?: string; off?: boolean; block?: true; alternate?: string; destination: string; gateway?: string; metric: number; portId?: string }[];
  rules: Rule[]; forwards?: Forward[]; mappings?: Mapping[]; nat?: { name: string; from: string; wan: string; address: string }[]; steering?: LineRule[]; vpn?: Vpn; tunnels?: Tunnel[]; routing?: Routing;
  multicast?: { networks: string[]; from?: string; channels?: string[]; sources?: string[] };
  /** Without `static` the provider gives the addresses. `id` is a network's place in the provider's block. */
  ipv6?: { wan: string; static?: { address: string; gateway: string; prefix: string }; networks: { network: string; id: number }[] };
};
export type State = {
  loopGuard?: {
    phase: "starting" | "live" | "error" | "stale";
    sampledAt: number;
    checked: string[];
    rows: {port: string; peer: string; status: "isolated" | "checking" | "protected" | "failed"; clean: number}[];
  };
  timeSynchronized?: "yes" | "no" | "unknown";
  routingWatch?: { online: boolean; total: number; alerts: { protocol: string; prefix: string; changes: number; last: number; withdrawn: boolean }[] };
  routingPeers?:{protocol?:string;bfd?:"up"|"down"|"unknown";bfdDetectMs?:number;bfdMismatch?:boolean;endpoint:string;authenticated:boolean;active:boolean;established?:boolean}[];
  routing?: "off"|"simulation"|"waiting"|"learned";
  sampledAt: number;
  /** The addresses each name in a list has now. */
  hosts?: Record<string, string[]>;
  relayExpected?: boolean;
  relay?: {
    at: number; active: number | null; stale: boolean; ready: boolean;
    paths: { line: string; relay: number; healthy: boolean; upstreamDown?: boolean; latencyMs: number | null }[];
    events: { at: number; previous: number | null; current: number | null }[];
  } | null;
  uplinks?: { links: { id: string; healthy: boolean; active: boolean; latency: number | null; jitter?: number | null; loss?: number | null; score?: number | null; stabilizing?: number; forecast?: { delay: number; risk: boolean } | null; preferred?: boolean; successes: number; failures: number; checked: number }[]; lastChange: number; error: string | null };
  /** What the lines without a fixed address have now. `clash` is a hotel network that uses the same addresses. */
  given?: { id: string; address: string | null; router: string | null; clash: string | null; trouble: "password" | "silent" | null }[];
  /** What the provider gave the line and each network. */
  six?: { line: string | null; router: string | null; networks: Record<string, string | null> };
  /** `ports` is null when the link can’t be read. */
  joined?: { portId: string; mode: "LACP" | "BACKUP"; ports: { portId: string; state: "working" | "waiting" | "not-joined" | "no-link" }[] | null }[];
  draft: null | { id: string; actor: string; time: number; stale: boolean; plan: Plan };
  simulation: boolean; legacy: boolean; config: Plan; base: string;
  pending: null | { id: string; actor: string; deadline: number };
  ports: { counters?: { rx: number; tx: number; drops: number } | null; portId: string; mac: string; state: string; speed: string; present: boolean }[];
  history: { time: number; actor: string; changes: string[]; event: string }[];
};
export type Preview = { changes: string[]; files: { filename: string; content: string }[]; firewall: string };
export type Net = { id: string; name: string; role: Role; subnet: string; internet: boolean; portId: string; vlan?: number; settings: NetSettings };

const INSIDE: Role[] = ["HOTSPOT", "CORPORATE", "IPTV", "PMS", "LAN"];
/** A phone or modem on USB. It is only in the plan while the hotel wants it as a backup line. */
export const USB_PORT = "port7";
/** Inside this device: where containers join its networks. It has no socket, and is only in the plan while it has a network. */
export const APPS_PORT = "port8";
export const isSocket = (p: { portId: string }) => p.portId !== APPS_PORT;
export const portNumber = (portId: string) => portId === USB_PORT ? "USB" : portId === APPS_PORT ? "Containers" : portId.replace("port", "");
export const placeOf = (n: Net) => !isSocket(n) ? "Inside this device" : "Port " + portNumber(n.portId) + (n.vlan === undefined ? "" : ", VLAN " + n.vlan);
export const kindOf = (n: Net) => isSocket(n) ? ROLES[n.role] : "Container network";
export const toNumber = (ip: string) => ip.split(".").reduce((total, v) => total * 256 + Number(v), 0);
const dotted = (n: number) => [24, 16, 8, 0].map((i) => (n >>> i) & 255).join(".");
/** An address counted from the start of a network, or from its end when negative. */
export function address(subnet: string, offset: number) {
  const [ip, bits] = subnet.split("/");
  return dotted(toNumber(ip) + (offset < 0 ? 2 ** (32 - Number(bits)) + offset : offset));
}
export const SUBNET = /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/;
export const defaultPool = (subnet: string): Pool => ({ start: address(subnet, 10), end: address(subnet, -6), lease: 86400 });
/** What a guest network does when nobody chose anything: 4 hours, because guests come and go. */
export const guestPool = (subnet: string): Pool => ({ ...defaultPool(subnet), lease: 14400 });

export function networksOf(d: Plan): Net[] {
  return d.ports.flatMap((p): Net[] =>
    p.tags
      ? p.tags.map((t) => {
          const role: Role = t.service === "GUEST" ? "HOTSPOT" : t.service === "LAN" ? "LAN" : "IPTV";
          return { id: "vlan" + t.id, name: t.name || { HOTSPOT: "Guest network ", LAN: "Private network ", IPTV: "TV network " }[role as "LAN"] + t.id, role, subnet: t.subnet, internet: !!t.internet, portId: p.portId, vlan: t.id, settings: t };
        })
      : p.subnet !== undefined && INSIDE.includes(p.role)
        ? [{ id: p.portId, name: p.name || ROLES[p.role], role: p.role, subnet: p.subnet, internet: !!p.internet, portId: p.portId, settings: p }]
        : [],
  );
}
/** The shared port that uses this port as part of its link. */
export const joinedTo = (d: Plan, portId: string) => d.ports.find((p) => p.bond?.with.includes(portId));
/** The network that uses this port as one more socket. */
export const lentTo = (d: Plan, portId: string) => networksOf(d).find((n) => (n.settings as Tag).ports?.includes(portId));
export const freePorts = (d: Plan) => d.ports.filter((p) => p.role === "SPARE" && !joinedTo(d, p.portId) && !lentTo(d, p.portId));
export const lines = (d: Plan) => d.ports.filter((p) => p.role === "WAN");
export const lineName = (p: Port) => p.name || (p.portId === USB_PORT ? "Internet over USB" : "Internet (port " + portNumber(p.portId) + ")");
/** The networks one side of a policy stands for. */
export const members = (d: Plan, side: string) => (side === "vpn" ? ["vpn", ...(d.vpn?.staff ?? []).map((p) => "vpn:" + p.name)] : side.startsWith("zone:") ? d.zones?.find((z) => "zone:" + z.name === side)?.networks ?? [] : [side]);
/** Everyone a policy can name who isn't in the hotel: all staff outside, one of them, a linked hotel, or an IPsec link. `access` is what the VPN page ticks. */
export const remotes = (d: Plan): { id: string; name: string; access: string[] }[] => [
  ...(d.vpn?.staff.length ? [{ id: "vpn", name: "Everyone on the VPN", access: [] }] : []),
  ...[...(d.vpn?.staff ?? []), ...(d.vpn?.sites ?? [])].filter((p) => p.name).map((p) => ({ id: "vpn:" + p.name, name: p.name, access: p.access })),
  ...(d.tunnels ?? []).filter((t) => t.name).map((t) => ({ id: "ipsec" + t.id, name: t.name, access: t.access }))];
const isRemote = (id: string) => /^(vpn($|:)|ipsec)/.test(id);
export function nameOf(d: Plan, id: string) {
  if (isRemote(id)) return remotes(d).find((r) => r.id === id)?.name ?? "Removed VPN";
  if (id.startsWith("zone:")) return id.slice(5);
  const line = lines(d).find((p) => p.portId === id);
  return line ? lineName(line) : networksOf(d).find((n) => n.id === id)?.name ?? "Removed network";
}
/** The settings behind a network, for editing. */
export function settingsOf(d: Plan, id: string): NetSettings | undefined {
  return networksOf(d).find((n) => n.id === id)?.settings;
}

export function freeSubnet(d: Plan) {
  const used = d.ports.flatMap((p) => [p.subnet, ...(p.tags ?? []).map((t) => t.subnet)]).filter((v) => v && SUBNET.test(v)).map((v) => [toNumber(address(v!, 0)), toNumber(address(v!, -1))]);
  let octet = 20;
  const taken = () => { const first = toNumber("10.10." + octet + ".0"); return used.some(([from, to]) => from <= first + 255 && to >= first); };
  while (octet < 250 && taken()) octet += 10;
  return "10.10." + octet + ".0/24";
}
export function freeVlan(d: Plan, from = 100, step = 10) {
  let id = from;
  while (d.ports.some((p) => p.vlanIds.includes(id))) id += step;
  return id;
}

export type NewNetwork = { kind: "GUEST" | "LAN" | "TV" | "APPS"; name: string; on: string; vlan?: number; subnet: string };
/** Adds a network on a VLAN, or on a whole free port when there is no VLAN. Returns its id. */
export function addNetwork(d: Plan, n: NewNetwork): string {
  if (n.kind === "APPS") {
    // Containers have no switch in between, so the number means nothing to the hotel. High ones stay clear of its own.
    const id = freeVlan(d, 4000, 1);
    let port = d.ports.find((v) => !isSocket(v));
    if (!port) d.ports.push(port = { ...spare(APPS_PORT), role: "VLAN_TRUNK", mode: "TRUNK", tags: [] });
    port.vlanIds.push(id);
    port.tags!.push({ id, ...(n.name && { name: n.name }), subnet: n.subnet, service: "LAN", internet: true });
    return "vlan" + id;
  }
  const p = d.ports.find((v) => v.portId === n.on)!;
  const internet = n.kind !== "TV", pool = (n.kind === "GUEST" ? guestPool : defaultPool)(n.subnet);
  if (n.vlan === undefined) {
    Object.assign(p, { role: { GUEST: "HOTSPOT", LAN: "LAN", TV: "IPTV" }[n.kind], mode: "ACCESS", vlanIds: [], ...(n.name && { name: n.name }), subnet: n.subnet, internet, pool });
    return p.portId;
  }
  if (p.role === "SPARE") Object.assign(p, { role: "VLAN_TRUNK", mode: "TRUNK", vlanIds: [], tags: [] });
  p.vlanIds.push(n.vlan);
  p.tags!.push({ id: n.vlan, ...(n.name && { name: n.name }), subnet: n.subnet, internet, pool, ...(n.kind === "TV" ? {} : { service: n.kind }) });
  return "vlan" + n.vlan;
}
export function removeNetwork(d: Plan, id: string) {
  const net = networksOf(d).find((n) => n.id === id)!;
  const p = d.ports.find((v) => v.portId === net.portId)!;
  if (net.vlan !== undefined) {
    if (p.native === net.vlan) delete p.native;
    p.tags = p.tags!.filter((t) => t.id !== net.vlan);
    p.vlanIds = p.vlanIds.filter((v) => v !== net.vlan);
    if (p.tags.length) return;
  }
  if (isSocket(p)) d.ports[d.ports.indexOf(p)] = spare(p.portId);
  else d.ports.splice(d.ports.indexOf(p), 1);
}
const spare = (portId: string): Port => ({ portId, interfaceName: portId, role: "SPARE", mode: "ACCESS", vlanIds: [] });

function references(d: Plan) {
  return [
    ...(d.zones ?? []).flatMap((z) => z.networks.map((_, i) => ({ label: "Zone “" + z.name + "”", at: z.networks as unknown as Record<string, unknown>, k: String(i) }))),
    ...d.rules.flatMap((r, i) => (["from", "to"] as const).map((k) => ({ label: "Policy “" + (r.name || i + 1) + "”", at: r as Record<string, unknown>, k }))),
    ...(d.nat ?? []).flatMap((r) => (["from", "wan"] as const).map((k) => ({ label: "Source address “" + r.name + "”", at: r as Record<string, unknown>, k }))),
    ...(d.steering ?? []).flatMap((r) => (["from", "wan"] as const).map((k) => ({ label: "Line rule “" + r.name + "”", at: r as Record<string, unknown>, k }))),
    ...(d.mappings ?? []).map((r) => ({ label: "One-to-one address “" + r.name + "”", at: r as Record<string, unknown>, k: "wan" })),
    ...(d.forwards ?? []).map((r) => ({ label: "Port forward “" + r.name + "”", at: r as Record<string, unknown>, k: "wan" })),
    ...(d.multicast ? [...d.multicast.networks.map((_, i) => ({ label: "TV multicast", at: d.multicast!.networks as unknown as Record<string, unknown>, k: String(i) })), { label: "TV multicast", at: d.multicast as Record<string, unknown>, k: "from" }] : []),
    ...(d.ipv6 ? [{ label: "IPv6", at: d.ipv6 as Record<string, unknown>, k: "wan" }, ...d.ipv6.networks.map((n) => ({ label: "IPv6", at: n as Record<string, unknown>, k: "network" }))] : []),
    ...d.routes.map((r) => ({ label: "Route " + r.destination, at: r as Record<string, unknown>, k: "portId" })),
    ...[d.routing?.share ?? [], d.routing?.ospf?.networks ?? []].flatMap((list) => list.map((_, i) => ({ label: "Dynamic routing", at: list as unknown as Record<string, unknown>, k: String(i) }))),
    ...(d.routing?.bgp?.peers ?? []).map((p) => ({ label: "Router “" + p.name + "”", at: p as Record<string, unknown>, k: "network" })),
    ...[...(d.vpn?.staff ?? []), ...(d.vpn?.sites ?? []), ...(d.tunnels ?? [])].flatMap((v) => v.access.map((_, i) => ({ label: "VPN “" + v.name + "”", at: v.access as unknown as Record<string, unknown>, k: String(i) }))),
  ];
}
/** Turns IPv6 on or off for one network. Its place in the provider's block never changes while it is on, so its addresses stay. */
export function setSix(d: Plan, network: string, on: boolean, wan: string) {
  const six = (d.ipv6 ??= { wan, networks: [] });
  if (!on) six.networks = six.networks.filter((n) => n.network !== network);
  else if (!six.networks.some((n) => n.network === network)) {
    let id = 0;
    while (six.networks.some((n) => n.id === id)) id++;
    six.networks.push({ network, id });
  }
  if (!six.networks.length) delete d.ipv6;
}
/** Policies that block addresses on the internet for a network with IPv6, but list only IPv4 ones. */
export function fourOnly(d: Plan) {
  const has = (side: string) => (side.startsWith("zone:") ? d.zones?.find((z) => "zone:" + z.name === side)?.networks ?? [] : [side]).some((id) => d.ipv6?.networks.some((n) => n.network === id));
  return d.rules.flatMap((r, i) => { const l = d.addressLists?.find((v) => v.name === r.destinationList); return !r.off && r.action === "drop" && has(r.from) && l?.entries.length && !l.six?.length ? [r.name || "Policy " + (i + 1)] : []; });
}
/** What would stop working if a network or line went away. */
export const usedBy = (d: Plan, id: string) => [...new Set(references(d).filter((r) => r.at[r.k] === id).map((r) => r.label))];
/** Points every rule at a network's new id. Swaps when both ids are in use. */
export function rename(d: Plan, from: string, to: string, swap = false) {
  for (const r of references(d)) {
    if (r.at[r.k] === from) r.at[r.k] = to;
    else if (swap && r.at[r.k] === to) r.at[r.k] = from;
  }
}
export function setVlan(d: Plan, id: string, vlan: number) {
  const net = networksOf(d).find((n) => n.id === id)!;
  const p = d.ports.find((v) => v.portId === net.portId)!;
  const i = p.tags!.findIndex((t) => t.id === net.vlan);
  if (p.native === net.vlan) p.native = vlan;
  p.tags![i].id = vlan;
  p.vlanIds[i] = vlan;
  rename(d, id, "vlan" + vlan);
}

export const gatewayOf = (n: Pick<Net, "subnet" | "settings">) => n.settings.gateway ?? address(n.subnet, 1);
/** Changes a network's addresses. A range or gateway address that no longer fits starts again; half-typed text changes neither. */
export function setSubnet(d: Plan, id: string, subnet: string) {
  const s = settingsOf(d, id)!, bits = Number(subnet.split("/")[1]);
  s.subnet = subnet;
  if (!SUBNET.test(subnet) || bits < 8 || bits > 28) return;
  const first = Math.floor(toNumber(subnet.split("/")[0]) / 2 ** (32 - bits)) * 2 ** (32 - bits), fits = (ip: string) => toNumber(ip) > first && toNumber(ip) < first + 2 ** (32 - bits) - 1;
  if (s.pool && !(fits(s.pool.start) && fits(s.pool.end))) Object.assign(s.pool, { start: defaultPool(subnet).start, end: defaultPool(subnet).end });
  if (s.gateway && !fits(s.gateway)) delete s.gateway;
  if (s.also) { s.also = s.also.filter(fits); if (!s.also.length) delete s.also; }
}
/** What the network form calls this network's type. */
export const kindOfNew = (n: Net): NewNetwork["kind"] => !isSocket(n) ? "APPS" : n.role === "HOTSPOT" ? "GUEST" : n.role === "IPTV" ? "TV" : "LAN";
/** Changes what a network is for or where it is, and keeps everything else that still makes sense. Returns its id, which can be new. */
export function moveNetwork(d: Plan, id: string, to: { kind?: NewNetwork["kind"]; on?: string; vlan?: number }): string {
  const net = networksOf(d).find((n) => n.id === id)!, was = kindOfNew(net), kind = to.kind ?? was;
  // Containers sit on no port, so leaving them needs one.
  const on = to.on ?? (isSocket(net) ? net.portId : (d.ports.find((p) => p.role === "VLAN_TRUNK" && isSocket(p)) ?? freePorts(d)[0]).portId);
  const vlan = to.on ? to.vlan : isSocket(net) ? net.vlan : freeVlan(d);
  const { name, internet, access, pool, off, signIn, nat, dhcp, gateway, also, limit, known, qos, preAuthHttps, preAuthSites } = net.settings, ports = (net.settings as Tag).ports;
  removeNetwork(d, id);
  const now = addNetwork(d, { kind, name: name ?? "", on, vlan, subnet: net.subnet }), s = settingsOf(d, now)! as Tag, guest = kind === "GUEST", apps = kind === "APPS";
  const keep = <K extends keyof Tag>(k: K, v: Tag[K] | undefined, may: boolean) => { if (v !== undefined && may) s[k] = v; };
  keep("internet", internet, kind === was);
  if (!apps) { if (pool) s.pool = pool; else if (dhcp === false) delete s.pool; }
  if (guest && s.pool) delete s.pool.dns;
  keep("off", off, true); keep("nat", nat, true); keep("dhcp", dhcp, !apps); keep("gateway", gateway, !apps); keep("also", also, !guest && !apps); keep("limit", limit, !guest); keep("known", known, !guest && !apps); keep("access", access, !guest && !apps);
  keep("signIn", signIn, guest); keep("qos", qos, guest); keep("preAuthHttps", preAuthHttps, guest); keep("preAuthSites", preAuthSites, guest);
  keep("ports", ports, !apps && vlan !== undefined);
  rename(d, id, now);
  return now;
}
/** Whether devices on the network's own port need no VLAN number. Only one network on a port can have that. */
export function setNative(d: Plan, id: string, on: boolean) {
  const net = networksOf(d).find((n) => n.id === id)!, p = d.ports.find((v) => v.portId === net.portId)!;
  if (on) p.native = net.vlan; else delete p.native;
}
/** The other sockets of a network. A port of its own becomes a shared one first, and its devices still need no VLAN number. */
export function setSockets(d: Plan, id: string, list: string[]): string {
  if (list.length && networksOf(d).find((n) => n.id === id)!.vlan === undefined) {
    id = moveNetwork(d, id, { on: id, vlan: freeVlan(d) });
    setNative(d, id, true);
  }
  const s = settingsOf(d, id) as Tag;
  if (list.length) s.ports = [...list].sort(); else delete s.ports;
  return id;
}
/** Always gives a device this address. */
export function reserve(d: Plan, id: string, device: { name: string; mac: string; address: string }) {
  const s = settingsOf(d, id)!, mac = device.mac.toLowerCase().replace(/-/g, ":"), pool = (s.pool ??= guestPool(s.subnet!));
  pool.reserved = [...(pool.reserved ?? []).filter((r) => r.mac !== mac), { ...device, mac }];
}

export type LiveRoute = { destination: string; gateway: string | null; port: string; metric: number; kind: string; up: boolean };
export type RouteRow = { to: string; via: string | null; port: string; metric: number | null; kind: "internet" | "network" | "static" | "vpn" | "learned" | "device"; name: string; state: "used" | "idle" | "off" | "draft" | "unknown"; block?: true; at?: number };
/** Every way this device sends traffic: what the plan asks for, matched with what the device does now. */
export function routeRows(d: Plan, applied: Plan, live: LiveRoute[] | null): RouteRow[] {
  const left = new Set(live ?? []), net = (cidr: string) => {
    if (!SUBNET.test(cidr)) return cidr;
    const [ip, bits] = cidr.split("/"), size = 2 ** (32 - Number(bits));
    return dotted(Math.floor(toNumber(ip) / size) * size) + "/" + bits;
  };
  const any = (to: string) => (to === "default" ? "0.0.0.0/0" : to.includes("/") ? to : to + "/32");
  const row = (kind: RouteRow["kind"], name: string, to: string, port: string, more: { via?: string | null; metric?: number; at?: number; off?: boolean; there?: boolean; block?: true } = {}): RouteRow => {
    const mine = [...left].filter((r) => any(r.destination) === to && r.port === port && (kind !== "static" || r.gateway === more.via));
    mine.forEach((r) => left.delete(r));
    return { to, port, kind, name, via: more.via ?? mine[0]?.gateway ?? null, metric: more.metric ?? null, ...(more.at !== undefined && { at: more.at }), ...(more.block && { block: true }),
      state: more.off ? "off" : more.there === false ? "draft" : !live ? "unknown" : mine.some((r) => r.up) ? "used" : "idle" };
  };
  const nets = networksOf(applied), wans = lines(applied), same = (r: Plan["routes"][number]) => { const { name: _, ...rest } = r; return JSON.stringify(rest); };
  const device = (p: Port) => p.pppoe ? p.portId.replace("port", "pppoe") : p.portId;
  const rows = [
    ...lines(d).flatMap((p) => { const there = wans.some((w) => w.portId === p.portId); return [row("internet", lineName(p), "0.0.0.0/0", device(p), { via: p.staticWan?.gateway, there }),
      ...(p.staticWan ? [row("internet", lineName(p), net(p.staticWan.address), p.portId, { there })] : [])]; }),
    ...networksOf(d).map((n) => row("network", n.name, net(n.subnet), n.id, { off: n.settings.off, there: nets.some((v) => v.id === n.id && v.subnet === n.subnet) })),
    ...d.routes.map((r, at) => row("static", r.name || "Route " + (at + 1), r.destination, r.portId ?? "", { via: r.gateway ?? null, block: r.block, metric: r.metric, at, off: r.off, there: applied.routes.some((v) => same(v) === same(r)) })),
    ...(d.vpn ? [row("vpn", "Staff VPN", net(d.vpn.subnet), "wg-hotel", { there: !!applied.vpn }), ...d.vpn.sites.flatMap((s) => s.networks.map((to) => row("vpn", s.name, net(to), "wg-hotel", { there: !!applied.vpn?.sites.some((v) => v.networks.includes(to)) })))] : []),
    ...(d.tunnels ?? []).flatMap((t) => t.networks.map((to) => row("vpn", t.name, net(to), "ipsec" + t.id, { there: !!applied.tunnels?.some((v) => v.id === t.id && v.networks.includes(to)) }))),
  ];
  const other = [...left].map((r): RouteRow => {
    const p = applied.ports.find((v) => v.portId === r.port || device(v) === r.port), learned = r.kind === "ospf" || r.kind === "bgp";
    // The second router of a static route, an address the provider gave, or something this device needs for itself.
    const ours = applied.routes.findIndex((v) => v.destination === any(r.destination) && v.alternate === r.gateway);
    return { to: any(r.destination), via: r.gateway, port: r.port, metric: r.metric || null, state: r.up ? "used" : "idle",
      ...(learned ? { kind: "learned", name: r.kind.toUpperCase() } : ours >= 0 && r.kind === "static" ? { kind: "static", name: applied.routes[ours].name || "Route " + (ours + 1) }
        : p?.role === "WAN" ? { kind: "internet", name: lineName(p) } : { kind: "device", name: p && (p.role === "MGMT" || p.role === "PAIR") ? ROLES[p.role] : r.port.startsWith("ipsec") || r.port === "wg-hotel" ? "VPN link" : "Port " + portNumber(r.port) }) };
  });
  const order = ["internet", "network", "static", "vpn", "learned", "device"];
  return [...rows, ...other].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}

/** Gives a private network a sign-in page. It becomes a guest network, so nothing on it reaches the others any more. */
export function toGuest(d: Plan, id: string) {
  const net = networksOf(d).find((n) => n.id === id)!, s = net.settings;
  if (net.vlan !== undefined) (s as Tag).service = "GUEST"; else (s as Port).role = "HOTSPOT";
  s.name = net.name; s.internet = true;
  delete s.access; delete s.signIn;
  // Guests always ask this gateway for names, or the sign-in page can't open.
  if (s.pool) delete s.pool.dns;
}
const joins = (d: Plan, r: Rule, from: string, to: string) => members(d, r.from).includes(from) && members(d, r.to).includes(to);
const plain = (r: Rule, from: string, to: string) => r.from === from && r.to === to && r.protocol === "any" && !r.sourceList && !r.destinationList;
/** Whether devices on one network may open connections to another: everything, only some services, or nothing. */
export function reach(d: Plan, from: string, to: string): "yes" | "some" | "no" {
  const { allow, rule } = decide(d, from, to, { protocol: "any" });
  if (allow) return "yes";
  return d.rules.slice(0, rule ?? undefined).some((r) => !r.off && r.action === "accept" && joins(d, r, from, to)) ? "some" : "no";
}
/** Allows or stops everything between two networks. Policies for single services stay as they are. */
export function setReach(d: Plan, from: string, to: string, on: boolean) {
  d.rules = d.rules.filter((r) => !(plain(r, from, to) && r.action === "accept"));
  const between = (word: string) => nameOf(d, from) + word + nameOf(d, to);
  if (!on) {
    // A wider policy, such as one for a zone, may still allow it.
    const { allow, rule } = decide(d, from, to, { protocol: "any" });
    if (allow) d.rules.splice(rule!, 0, { name: between(" not to ").slice(0, 40).trimEnd(), from, to, protocol: "any", action: "drop" });
    return;
  }
  const first = d.rules.findIndex((r) => joins(d, r, from, to) && r.action === "drop");
  d.rules.splice(first < 0 ? d.rules.length : first, 0, { name: between(" to ").slice(0, 40).trimEnd(), from, to, protocol: "any", action: "accept" });
}
export type Seen = { from: string; to: string; service: string; count: number; ago: number };
const home = (d: Plan, ip: string) => networksOf(d).find((n) => toNumber(ip) >= toNumber(address(n.subnet, 0)) && toNumber(ip) <= toNumber(address(n.subnet, -1)));
export const networkOf = (d: Plan, ip: string) => home(d, ip)?.name;
/** Drafts a policy for one refused connection: these two devices and this service, nothing else. Returns its place, or null when a network is gone. */
export function allowRefused(d: Plan, s: Pick<Seen, "from" | "to" | "service">): number | null {
  const from = home(d, s.from), to = home(d, s.to), [protocol, port] = s.service.split("/");
  if (!from || !to) return null;
  const list = (ip: string) => {
    const known = d.addressLists?.find((l) => l.entries.join() === ip && !l.hosts?.length);
    if (known) return known.name;
    const name = "Device-" + ip.replaceAll(".", "-");
    (d.addressLists ??= []).push({ name, entries: [ip] });
    return name;
  };
  const service = { protocol: protocol as "tcp", port: Number(port) }, name = s.from + " to " + s.to, long = name + " (" + serviceText(service) + ")";
  const block = d.rules.findIndex((r) => !r.off && r.action === "drop" && joins(d, r, from.id, to.id)), at = block < 0 ? d.rules.length : block;
  d.rules.splice(at, 0, { name: long.length > 40 ? name : long, from: from.id, to: to.id, sourceList: list(s.from), destinationList: list(s.to), ...service, action: "accept" });
  return at;
}
/** Reserved addresses from a spreadsheet or another gateway's export: a name, a MAC and an address on each line, in any order. */
export function readReserved(text: string) {
  const list: { name: string; mac: string; address: string }[] = [], bad: string[] = [];
  for (const line of text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const cells = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ""));
    const hex = (c: string) => c.replace(/[:.-]/g, "").toLowerCase(), mac = cells.find((c) => /^[0-9a-f]{12}$/.test(hex(c))), ip = cells.find((c) => /^\d{1,3}(\.\d{1,3}){3}$/.test(c));
    if (mac && ip) list.push({ name: cells.find((c) => c && c !== mac && c !== ip) ?? "", mac: hex(mac).match(/../g)!.join(":"), address: ip });
    // A line of column names isn't a mistake.
    else if (list.length || bad.length || !/mac/i.test(line)) bad.push(line);
  }
  return { list, bad };
}

/** Changes what a port is for. The staff, property system and management ports exist once, so choosing one moves it. */
export function assign(d: Plan, p: Port, role: Role) {
  if (role === p.role) return;
  const whole = joinedTo(d, p.portId);
  if (whole) {
    whole.bond!.with = whole.bond!.with.filter((v) => v !== p.portId);
    if (!whole.bond!.with.length) delete whole.bond;
  }
  const holder = ["CORPORATE", "PMS", "MGMT", "PAIR"].includes(role) ? d.ports.find((v) => v.role === role) : undefined;
  if (holder) {
    const move = (v: Port, id: string) => ({ ...v, portId: id, interfaceName: v.pppoe ? "pppoe" + portNumber(id) : id });
    const [a, b] = [p.portId, holder.portId];
    d.ports = d.ports.map((v) => (v === p ? move(holder, a) : v === holder ? move(p, b) : v));
    rename(d, a, b, true);
    return;
  }
  const port = { ...spare(p.portId), role };
  if (INSIDE.includes(role)) port.subnet = freeSubnet(d);
  if (role === "VLAN_TRUNK") {
    const id = freeVlan(d);
    Object.assign(port, { mode: "TRUNK", vlanIds: [id], tags: [{ id, subnet: freeSubnet(d) }] });
  }
  if (["CORPORATE", "HOTSPOT", "IPTV", "LAN"].includes(role)) port.internet = ["CORPORATE", "HOTSPOT"].includes(role);
  d.ports[d.ports.indexOf(p)] = port;
  watch(d, port);
}
/** Several lines each need an address to check. A single one needs none. */
function watch(d: Plan, added?: Port) {
  const wans = lines(d);
  for (const w of wans) {
    if (wans.length === 1) delete w.uplink;
    else {
      // A public name server that also answers on 443. A new line starts as a backup.
      w.uplink ??= { target: "9.9.9.9", port: 443, tier: w === added ? Math.min(4, 1 + Math.max(1, ...wans.filter((v) => v !== added).map((v) => v.uplink?.tier ?? 1))) : 1, weight: 1 };
    }
  }
}
/** Mobile data is limited, so this line comes after every other one. */
export function addUsb(d: Plan) {
  const port: Port = { ...spare(USB_PORT), role: "WAN", name: "Backup over USB" }, others = lines(d);
  d.ports.push(port);
  watch(d, port);
  if (port.uplink) port.uplink.tier = Math.min(4, Math.max(...others.map((p) => p.uplink!.tier)) + 1);
}
export function removeUsb(d: Plan) {
  d.ports = d.ports.filter((p) => p.portId !== USB_PORT);
  watch(d);
}

/** How an internet line gets its address. A PPPoE line has an interface of its own, which the firewall works on. */
export function setLine(p: Port, how: "dhcp" | "pppoe" | "static") {
  if (how !== "static") delete p.staticWan; else p.staticWan ??= { address: "", gateway: "", dns: [""] };
  if (how !== "pppoe") delete p.pppoe; else p.pppoe ??= { user: "", key: "", dns: ["9.9.9.9", "149.112.112.112"] };
  p.interfaceName = p.pppoe ? "pppoe" + portNumber(p.portId) : p.portId;
}
/** What a line has now, or what is wrong with it. */
export function lineNow(p: Port, given: State["given"]): { text: string; problem?: string } {
  if (p.staticWan) return { text: p.staticWan.address };
  const kind = p.pppoe ? "PPPoE" : "Automatic", now = given?.find((v) => v.id === p.portId);
  if (!now) return { text: kind };
  if (now.clash) return { text: now.address!, problem: "The provider’s box uses the same addresses as one of the hotel’s networks, so some devices can’t be reached. Change the address range on the box." };
  if (now.address) return { text: now.address };
  if (p.portId === USB_PORT) return { text: kind, problem: "No internet over USB yet. Connect the phone and turn on USB tethering, or connect the modem." };
  return { text: kind, problem: now.trouble === "password" ? "The provider refused the username or password." : now.trouble === "silent" ? "Nothing from the provider answers. Check the cable, the modem and the VLAN number." : p.pppoe ? "Not connected yet." : "The provider hasn’t given an address yet." };
}

export const SERVICES: Record<string, Service> = {
  "Any service": { protocol: "any" }, HTTPS: { protocol: "tcp", port: 443 }, HTTP: { protocol: "tcp", port: 80 }, DNS: { protocol: "udp", port: 53 },
  NTP: { protocol: "udp", port: 123 }, SMTP: { protocol: "tcp", port: 25 }, SSH: { protocol: "tcp", port: 22 }, "Remote Desktop": { protocol: "tcp", port: 3389 },
  "Windows file sharing": { protocol: "tcp", port: 445 }, Printing: { protocol: "tcp", port: 9100 }, SIP: { protocol: "udp", port: 5060 },
  RTSP: { protocol: "tcp", port: 554 }, SNMP: { protocol: "udp", port: 161 }, RADIUS: { protocol: "udp", port: 1812 },
};
/** Services that belong together. Picking one copies it into the plan, where it can be changed. */
export const SERVICE_GROUPS: ServiceGroup[] = [
  { name: "Web", tcp: ["80", "443"], udp: ["443"] }, { name: "Email", tcp: ["25", "110", "143", "465", "587", "993", "995"] }, { name: "Names and time", tcp: ["53"], udp: ["53", "123"] },
  { name: "Printers", tcp: ["515", "631", "9100"], udp: ["161"] }, { name: "Cameras", tcp: ["80", "443", "554", "8554"], udp: ["554"] }, { name: "Phones (SIP)", tcp: ["5060-5061"], udp: ["5060-5061", "10000-20000"] },
  { name: "Windows domain", tcp: ["53", "88", "135", "389", "445", "464", "636", "3268-3269", "49152-65535"], udp: ["53", "88", "123", "389", "464"] },
  { name: "Remote support", tcp: ["22", "3389", "5900"], udp: ["3389"] }, { name: "Databases", tcp: ["1433", "1521", "3306", "5432"] }, { name: "Casting", tcp: ["8008-8009", "8443"], udp: ["32768-61000"] }, { name: "Ping", ping: true },
];
export const groupText = (g: ServiceGroup) => [...(g.tcp?.length ? ["TCP " + g.tcp.join(", ")] : []), ...(g.udp?.length ? ["UDP " + g.udp.join(", ")] : []), ...(g.ping ? ["Ping"] : [])].join("; ");
export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const hoursText = (h: Hours) => (h.days.length === 7 ? "Every day" : h.days.length === 5 && !h.days.includes(0) && !h.days.includes(6) ? "Monday to Friday" : [...h.days].sort().map((v) => DAYS[v].slice(0, 3)).join(", ")) + (h.from === h.to ? ", all day" : ", " + h.from + " to " + h.to);
const same = (a: Partial<Rule>, b: Service) => (a.protocol ?? "any") === b.protocol && a.port === b.port && a.portEnd === b.portEnd;
export const serviceName = (s: Partial<Rule>) => Object.entries(SERVICES).find(([, v]) => same(s, v))?.[0];
export const serviceText = (s: Partial<Rule>) => s.protocol === "group" ? s.service ?? "" : serviceName(s) ?? (s.protocol ?? "any").toUpperCase() + " " + (s.port ?? "?") + (s.portEnd ? "–" + s.portEnd : "");

/** Replaces a policy that opens everything with one for each service it was used for. The order stays, so nothing else is decided differently. */
export function limitRule(d: Plan, k: number, services: Service[]) {
  const { name, protocol: _p, port: _a, portEnd: _b, service: _c, ...rest } = d.rules[k];
  d.rules.splice(k, 1, ...services.map((s) => { const end = " (" + serviceText(s) + ")"; return { ...(name && { name: name.slice(0, 40 - end.length).trimEnd() + end }), ...rest, ...s }; }));
}

/** DHCP options staff can set. The gateway sends the router, name server and lease itself. */
export const DHCP_OPTIONS: Record<number, [string, string]> = {
  42: ["Time servers (42)", "10.10.40.5"], 43: ["Access point controller (43)", "01:04:0a:0a:28:05"], 66: ["Boot server name (66)", "phones.hotel.example"],
  67: ["Boot file (67)", "config.cfg"], 138: ["Wireless controller, CAPWAP (138)", "10.10.40.5"], 150: ["Phone servers (150)", "10.10.40.5"], 160: ["Phone settings address (160)", "https://phones.hotel.example/"],
};

/** Split typing such as "9.9.9.9, 1.1.1.1" without losing the comma someone just typed. */
export const listOf = (text: string) => (text.trim() ? text.split(",").map((v) => v.trim()) : []);
/** People paste addresses from the browser bar or write *.example.com. The name alone already covers what's under it. */
export const site = (x: string) => x.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^\*\./, "");

/** A WireGuard profile for one person. The private key is only ever in this text. */
export function portableProfile(d: Plan, person: number, keys: { privateKey: string; gatewayKey: string }, host: string) {
  const vpn = d.vpn!, p = vpn.staff[person], nets = networksOf(d);
  // A policy can open a network that isn't ticked for them, and their device has to know the way there.
  const opened = d.rules.filter((r) => !r.off && r.action === "accept" && members(d, r.from).includes("vpn:" + p.name)).flatMap((r) => members(d, r.to));
  const reach = [...new Set([...p.access, ...opened])].flatMap((id) => nets.find((n) => n.id === id)?.subnet ?? []);
  return `[Interface]\nPrivateKey = ${keys.privateKey}\nAddress = ${p.address}/32\n\n[Peer]\nPublicKey = ${keys.gatewayKey}\nEndpoint = ${host}:${vpn.port}\nAllowedIPs = ${reach.join(", ")}\nPersistentKeepalive = 25\n`;
}
export type Peer = { name: string; network: string; address: string; as: number; key?: string };
export type Routing = { share: string[]; accept: string[]; ospf?: { networks: string[]; area: number; kind?: "stub" | "nssa"; key: string }; bgp?: { as: number; peers: Peer[] } };
export type RoutingState = { neighbours: { kind: "ospf" | "bgp"; address: string; up: boolean; seconds: number | null; routes: number | null }[]; routes: { to: string; via: string; kind: "ospf" | "bgp"; used: boolean }[]; total: number };
export type TunnelState = { id: number; up: boolean; seconds: number | null; rx: number; tx: number; reason: "key" | "settings" | "networks" | "silent" | null };
/** What staff can do about a link that is down, from what the two firewalls told each other. */
export const TUNNEL_WHY: Record<string, string> = {
  key: "The shared key or an ID is different on the other side.", settings: "The other side allows none of our ciphers. Use AES-256, SHA-256 and group 14, 19 or 20 there.",
  networks: "The networks listed here and on the other side are different.", silent: "The other side doesn’t answer. Check its address, and that UDP 500 and 4500 are open.",
};
/** What the other firewall's administrator needs. The key is given separately. */
export function tunnelSheet(d: Plan, t: Tunnel, ours: string) {
  const nets = networksOf(d);
  return ["IPsec link: " + t.name, "Version: IKEv2, shared key", "This hotel’s address: " + (ours || "ask the hotel"), "This hotel’s ID: " + (t.ourId || ours || "its address"), "Your ID: " + (t.theirId ?? t.remote ?? ""),
    "Networks at the hotel: " + t.access.flatMap((id) => nets.find((n) => n.id === id)?.subnet ?? []).join(", "), "Your networks: " + (t.networks.join(", ") || "as your router reports them"),
    ...(t.inside ? ["Traffic selectors: 0.0.0.0/0 on both sides, route-based (the routes decide what uses the link)", "This hotel’s address on the link: " + t.inside + ". Yours is another one in the same network"] : []),
    "Phase 1: AES-256-GCM or AES-256 with SHA-256, group 20, 19 or 14, 8 hours", "Phase 2: AES-256-GCM or AES-256 with SHA-256, forward secrecy group 20, 19 or 14, 1 hour"].join("\n");
}
export function freeVpnAddress(vpn: Vpn) {
  let i = 2;
  while (vpn.staff.some((p) => p.address === address(vpn.subnet, i))) i++;
  return address(vpn.subnet, i);
}
export const bytes = (n: number) => (n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : n < 1073741824 ? (n / 1048576).toFixed(1) + " MB" : (n / 1073741824).toFixed(1) + " GB");

function ipv4(value: string) {
  const octets = value.split(".");
  if (octets.length !== 4 || octets.some(v => !/^(0|[1-9][0-9]{0,2})$/.test(v) || Number(v) > 255)) return null;
  return octets.reduce((n,v) => n * 256 + Number(v), 0);
}

// Unknown addresses and incomplete drafts must never produce a definite match.
function containsAddress(entry: string, address: string): boolean | undefined {
  const [base, bits = "32", ...extra] = entry.split("/");
  const network = ipv4(base), ip = ipv4(address);
  if (network === null || ip === null || extra.length || !/^(0|[1-9][0-9]?)$/.test(bits) || +bits > 32) return;
  const size = 2 ** (32 - Number(bits));
  return Math.floor(network / size) === Math.floor(ip / size);
}

export function flowProblem(d: Plan, from: string, to: string, source: string, destination: string, service: Service) {
  const nets = networksOf(d), a = nets.find(n => n.id === from), b = nets.find(n => n.id === to);
  const far = (id: string) => /^(vpn|ipsec)/.test(id);
  if ((!a && !far(from)) || (to && !b && !far(to)) || from === to) return "Choose two different networks.";
  if (source && a && !containsAddress(a.subnet, source)) return "Enter a source IPv4 address in " + a.subnet + ".";
  if (destination && ipv4(destination) === null) return "Enter a valid destination IPv4 address.";
  if (destination && b && !containsAddress(b.subnet, destination)) return "Choose an address in " + b.subnet + ".";
  if (destination && !to && nets.some(n => containsAddress(n.subnet, destination))) return "Choose the local destination network instead of Internet.";
  if (service.protocol === "any" || !service.port || !Number.isInteger(service.port) || service.port < 1 || service.port > 65535 ||
    (service.portEnd !== undefined && service.portEnd !== service.port)) return "Choose one service and a single port from 1 to 65535 to test a connection.";
  return "";
}

function inList(d: Plan, name?: string, address?: string) {
  if (!name) return true;
  if (!address) return;
  const lists = d.addressLists?.filter(l => l.name === name);
  if (lists?.length !== 1 || !(lists[0].entries.length || lists[0].hosts?.length)) return;
  const matches = lists[0].entries.map(entry => containsAddress(entry, address));
  if (!matches.includes(undefined)) return matches.includes(true) || (lists[0].hosts?.length ? undefined : false);
}

/** On the clock those hours are written for, as the gateway counts them. */
function inHours(h: Hours, at: Date) {
  const part = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: h.timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map((p) => [p.type, p.value]));
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(part.weekday), time = part.hour + ":" + part.minute;
  if (h.from < h.to) return h.days.includes(day) && time >= h.from && time < h.to;
  return (h.days.includes(day) && time >= h.from) || (h.from !== h.to && h.days.includes((day + 6) % 7) && time < h.to);
}
/** Which policy decides about a connection. `maybe` are earlier ones that only cover some addresses, or some hours when no time is given. */
export function decide(d: Plan, from: string, to: string, s: Service, at?: Date, flow?: { source: string; destination: string }): { allow: boolean; rule: number | null; why: string; maybe: number[] } {
  const wans = lines(d).map((p) => p.portId), maybe: number[] = [], net = networksOf(d).find((n) => n.id === from);
  if ((net?.role === "HOTSPOT" && to) || networksOf(d).some(n=>n.id===to&&n.role==="HOTSPOT")) return { allow: false, rule: null, why: "because guest networks never reach other networks.", maybe };
  for (const [i, r] of d.rules.entries()) {
    const group = r.protocol === "group" && s.protocol !== "any" ? d.services?.find((g) => g.name === r.service)?.[s.protocol] : undefined;
    const service = r.protocol === "any" || group?.some((v) => { const [a, b = a] = v.split("-").map(Number); return !!s.port && s.port >= a && (s.portEnd ?? s.port) <= b; }) || (r.protocol === s.protocol && (!r.port || (!!s.port && s.port >= r.port && (s.portEnd ?? s.port) <= (r.portEnd ?? r.port))));
    if (r.off || (r.until && r.until <= (at?.getTime() ?? Date.now())) || !members(d, r.from).includes(from) || (to ? !members(d, r.to).includes(to) : !wans.includes(r.to)) || !service) continue;
    const hours = r.when && at ? d.schedules?.find((h) => h.name === r.when) : undefined;
    if (r.when && at && !(hours && inHours(hours, at))) continue;
    const src = inList(d, r.sourceList, flow?.source), dst = inList(d, r.destinationList, flow?.destination);
    if (src === false || dst === false) continue;
    if (src === undefined || dst === undefined || (!at && (r.when || r.until))) { maybe.push(i); continue; }
    return { allow: r.action === "accept", rule: i, why: "", maybe };
  }
  const far = remotes(d).find((r) => r.id === from) ?? remotes(d).find((r) => r.id === to);
  // Someone who works from outside only calls in. A linked hotel is open both ways.
  if (far?.access.includes(far.id === from ? to : from) && (far.id === from || !d.vpn?.staff.some((p) => "vpn:" + p.name === to))) return { allow: true, rule: null, why: "because the VPN page opens this network.", maybe };
  return to ? { allow: false, rule: null, why: "because no policy allows it.", maybe } : { allow: !!net?.internet, rule: null, why: net?.internet ? "because this network may use the internet." : "because this network may not use the internet.", maybe };
}
