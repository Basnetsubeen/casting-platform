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
  qos?: { downKbps: number; upKbps: number; priorityKbps: number }; preAuthHttps?: string[]; preAuthSites?: string[];
};
export type Tag = NetSettings & { id: number; subnet: string; service?: "GUEST" | "LAN" };
export type Port = NetSettings & {
  portId: string; interfaceName: string; role: Role; mode: "ACCESS" | "TRUNK"; vlanIds: number[]; tags?: Tag[];
  /** Unused ports that work as one link with this shared port. */
  bond?: { with: string[]; mode: "LACP" | "BACKUP" };
  uplink?: { target: string; port: number; weight: number; tier: number; maxMs?: number; maxJitter?: number; maxLoss?: number };
  staticWan?: { address: string; gateway: string; dns: string[] };
  /** `key` only names the password, which stays on the gateway. */
  pppoe?: { user: string; key: string; dns: string[]; vlan?: number; service?: string };
};
export type Service = { protocol: "tcp" | "udp" | "any"; port?: number; portEnd?: number };
export type Rule = Service & { name?: string; off?: boolean; window?: {days:number[]; start:number; end:number}; from: string; to: string; sourceList?: string; destinationList?: string; action: "accept" | "drop" };
export type Forward = { name: string; protocol: "tcp" | "udp"; port: number; to: string; toPort: number; off?: boolean; targetNetwork?: string; sourceList?: string; sources?: string[]; wan?: string; address?: string };
/** One device with a public address of its own. */
export type Mapping = { name: string; wan: string; address: string; to: string; tcp?: string[]; udp?: string[]; sourceList?: string; sources?: string[] };
export type LineRule = Partial<Service> & { name: string; from: string; destinationList?: string; sites?: string[]; wan: string; only?: boolean };
export type Vpn = {
  port: number; subnet: string;
  staff: { name: string; publicKey: string; address: string; access: string[] }[];
  sites: { name: string; publicKey: string; endpoint?: string; networks: string[]; access: string[] }[];
};
/** An IPsec link to another maker's firewall. `key` only names the shared key. */
export type Tunnel = { id: number; name: string; remote?: string; theirId?: string; ourId?: string; key: string; networks: string[]; access: string[] };
export type Plan = {
  version: 2; ports: Port[];
  guestDns?: { servers?: string[]; names?: { name: string; address: string }[] };
  addressLists?: { name: string; entries: string[] }[];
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
  routes: { alternate?: string; destination: string; gateway: string; metric: number; portId: string }[];
  securityZones?: { name: string; members: string[] }[];
  rules: Rule[]; forwards?: Forward[]; mappings?: Mapping[]; nat?: { name: string; from: string; wan: string; address: string }[]; steering?: LineRule[]; vpn?: Vpn; tunnels?: Tunnel[];
  multicast?: { networks: string[]; from?: string; channels?: string[]; sources?: string[] };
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
  relayExpected?: boolean;
  relay?: {
    at: number; active: number | null; stale: boolean; ready: boolean;
    paths: { line: string; relay: number; healthy: boolean; upstreamDown?: boolean; latencyMs: number | null }[];
    events: { at: number; previous: number | null; current: number | null }[];
  } | null;
  uplinks?: { links: { id: string; healthy: boolean; active: boolean; latency: number | null; jitter?: number | null; loss?: number | null; score?: number | null; stabilizing?: number; forecast?: { delay: number; risk: boolean } | null; preferred?: boolean; successes: number; failures: number; checked: number }[]; lastChange: number; error: string | null };
  /** What the lines without a fixed address have now. `clash` is a hotel network that uses the same addresses. */
  given?: { id: string; address: string | null; router: string | null; clash: string | null; trouble: "password" | "silent" | null }[];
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
export const portNumber = (portId: string) => portId.replace("port", "");
const toNumber = (ip: string) => ip.split(".").reduce((total, v) => total * 256 + Number(v), 0);
const dotted = (n: number) => [24, 16, 8, 0].map((i) => (n >>> i) & 255).join(".");
/** An address counted from the start of a network, or from its end when negative. */
export function address(subnet: string, offset: number) {
  const [ip, bits] = subnet.split("/");
  return dotted(toNumber(ip) + (offset < 0 ? 2 ** (32 - Number(bits)) + offset : offset));
}
export const SUBNET = /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/;
export const defaultPool = (subnet: string): Pool => ({ start: address(subnet, 10), end: address(subnet, -6), lease: 86400 });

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
export const freePorts = (d: Plan) => d.ports.filter((p) => p.role === "SPARE" && !joinedTo(d, p.portId));
export const lines = (d: Plan) => d.ports.filter((p) => p.role === "WAN");
export const lineName = (p: Port) => p.name || "Internet (port " + portNumber(p.portId) + ")";
export function nameOf(d: Plan, id: string) {
  const line = lines(d).find((p) => p.portId === id);
  return line ? lineName(line) : networksOf(d).find((n) => n.id === id)?.name ?? "Removed network";
}
/** The settings behind a network, for editing. */
export function settingsOf(d: Plan, id: string): NetSettings | undefined {
  return networksOf(d).find((n) => n.id === id)?.settings;
}

export function freeSubnet(d: Plan) {
  const used = d.ports.flatMap((p) => [p.subnet, ...(p.tags ?? []).map((t) => t.subnet)]);
  let octet = 20;
  while (octet < 254 && used.includes("10.10." + octet + ".0/24")) octet += 10;
  return "10.10." + octet + ".0/24";
}
export function freeVlan(d: Plan, from = 100) {
  let id = from;
  while (d.ports.some((p) => p.vlanIds.includes(id))) id += 10;
  return id;
}

export type NewNetwork = { kind: "GUEST" | "LAN" | "TV"; name: string; on: string; vlan?: number; subnet: string };
/** Adds a network on a VLAN, or on a whole free port when there is no VLAN. Returns its id. */
export function addNetwork(d: Plan, n: NewNetwork): string {
  const p = d.ports.find((v) => v.portId === n.on)!;
  const internet = n.kind !== "TV";
  if (n.vlan === undefined) {
    Object.assign(p, { role: { GUEST: "HOTSPOT", LAN: "LAN", TV: "IPTV" }[n.kind], mode: "ACCESS", vlanIds: [], name: n.name, subnet: n.subnet, internet, pool: defaultPool(n.subnet) });
    return p.portId;
  }
  if (p.role === "SPARE") Object.assign(p, { role: "VLAN_TRUNK", mode: "TRUNK", vlanIds: [], tags: [] });
  p.vlanIds.push(n.vlan);
  p.tags!.push({ id: n.vlan, name: n.name, subnet: n.subnet, internet, pool: defaultPool(n.subnet), ...(n.kind === "TV" ? {} : { service: n.kind }) });
  return "vlan" + n.vlan;
}
export function removeNetwork(d: Plan, id: string) {
  const net = networksOf(d).find((n) => n.id === id)!;
  const p = d.ports.find((v) => v.portId === net.portId)!;
  if (net.vlan !== undefined) {
    p.tags = p.tags!.filter((t) => t.id !== net.vlan);
    p.vlanIds = p.vlanIds.filter((v) => v !== net.vlan);
    if (p.tags.length) return;
  }
  d.ports[d.ports.indexOf(p)] = spare(p.portId);
}
const spare = (portId: string): Port => ({ portId, interfaceName: portId, role: "SPARE", mode: "ACCESS", vlanIds: [] });

function references(d: Plan) {
  return [
    ...d.rules.flatMap((r, i) => (["from", "to"] as const).map((k) => ({ label: "Policy “" + (r.name || i + 1) + "”", at: r as Record<string, unknown>, k }))),
    ...(d.nat ?? []).flatMap((r) => (["from", "wan"] as const).map((k) => ({ label: "Source address “" + r.name + "”", at: r as Record<string, unknown>, k }))),
    ...(d.steering ?? []).flatMap((r) => (["from", "wan"] as const).map((k) => ({ label: "Line rule “" + r.name + "”", at: r as Record<string, unknown>, k }))),
    ...(d.mappings ?? []).map((r) => ({ label: "One-to-one address “" + r.name + "”", at: r as Record<string, unknown>, k: "wan" })),
    ...(d.forwards ?? []).map((r) => ({ label: "Port forward “" + r.name + "”", at: r as Record<string, unknown>, k: "wan" })),
    ...(d.multicast ? [...d.multicast.networks.map((_, i) => ({ label: "TV multicast", at: d.multicast!.networks as unknown as Record<string, unknown>, k: String(i) })), { label: "TV multicast", at: d.multicast as Record<string, unknown>, k: "from" }] : []),
    ...d.routes.map((r) => ({ label: "Route " + r.destination, at: r as Record<string, unknown>, k: "portId" })),
    ...[...(d.vpn?.staff ?? []), ...(d.vpn?.sites ?? []), ...(d.tunnels ?? [])].flatMap((v) => v.access.map((_, i) => ({ label: "VPN “" + v.name + "”", at: v.access as unknown as Record<string, unknown>, k: String(i) }))),
  ];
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
  p.tags![i].id = vlan;
  p.vlanIds[i] = vlan;
  rename(d, id, "vlan" + vlan);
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
const plain = (r: Rule, from: string, to: string) => !r.window && r.from === from && r.to === to && r.protocol === "any" && !r.sourceList && !r.destinationList;
/** Whether devices on one network may open connections to another: everything, only some services, or nothing. */
export function reach(d: Plan, from: string, to: string): "yes" | "some" | "no" {
  if (decide(d, from, to, { protocol: "any" }).allow) return "yes";
  return d.rules.some((r) => !r.off && r.action === "accept" && r.from === from && r.to === to) ? "some" : "no";
}
/** Allows or stops everything between two networks. Policies for single services stay as they are. */
export function setReach(d: Plan, from: string, to: string, on: boolean) {
  d.rules = d.rules.filter((r) => !(plain(r, from, to) && r.action === "accept"));
  if (!on) return;
  const first = d.rules.findIndex((r) => r.from === from && r.to === to && r.action === "drop");
  d.rules.splice(first < 0 ? d.rules.length : first, 0, { name: (nameOf(d, from) + " to " + nameOf(d, to)).slice(0, 60), from, to, protocol: "any", action: "accept" });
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
  const wans = lines(d);
  for (const w of wans) {
    if (wans.length === 1) delete w.uplink;
    else {
      // A public name server that also answers on 443. A new line starts as a backup.
      w.uplink ??= { target: "9.9.9.9", port: 443, tier: w === port ? Math.min(4, 1 + Math.max(1, ...wans.filter(v => v !== port).map(v => v.uplink?.tier ?? 1))) : 1, weight: 1 };
    }
  }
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
  return { text: kind, problem: now.trouble === "password" ? "The provider refused the username or password." : now.trouble === "silent" ? "Nothing from the provider answers. Check the cable, the modem and the VLAN number." : p.pppoe ? "Not connected yet." : "The provider hasn’t given an address yet." };
}

export const SERVICES: Record<string, Service> = {
  "Any service": { protocol: "any" }, HTTPS: { protocol: "tcp", port: 443 }, HTTP: { protocol: "tcp", port: 80 }, DNS: { protocol: "udp", port: 53 },
  NTP: { protocol: "udp", port: 123 }, SMTP: { protocol: "tcp", port: 25 }, SSH: { protocol: "tcp", port: 22 }, "Remote Desktop": { protocol: "tcp", port: 3389 },
  "Windows file sharing": { protocol: "tcp", port: 445 }, Printing: { protocol: "tcp", port: 9100 }, SIP: { protocol: "udp", port: 5060 },
  RTSP: { protocol: "tcp", port: 554 }, SNMP: { protocol: "udp", port: 161 }, RADIUS: { protocol: "udp", port: 1812 },
};
const same = (a: Partial<Service>, b: Service) => (a.protocol ?? "any") === b.protocol && a.port === b.port && a.portEnd === b.portEnd;
export const serviceName = (s: Partial<Service>) => Object.entries(SERVICES).find(([, v]) => same(s, v))?.[0];
export const serviceText = (s: Partial<Service>) => serviceName(s) ?? (s.protocol ?? "any").toUpperCase() + " " + (s.port ?? "?") + (s.portEnd ? "–" + s.portEnd : "");

/** Replaces a policy that opens everything with one for each service it was used for. The order stays, so nothing else is decided differently. */
export function limitRule(d: Plan, k: number, services: Service[]) {
  const { name, protocol: _p, port: _a, portEnd: _b, ...rest } = d.rules[k];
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
  const reach = p.access.flatMap((id) => nets.find((n) => n.id === id)?.subnet ?? []);
  return `[Interface]\nPrivateKey = ${keys.privateKey}\nAddress = ${p.address}/32\n\n[Peer]\nPublicKey = ${keys.gatewayKey}\nEndpoint = ${host}:${vpn.port}\nAllowedIPs = ${reach.join(", ")}\nPersistentKeepalive = 25\n`;
}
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
    "Networks at the hotel: " + t.access.flatMap((id) => nets.find((n) => n.id === id)?.subnet ?? []).join(", "), "Your networks: " + t.networks.join(", "),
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
  if (!a || (to && !b) || from === to) return "Choose two different networks.";
  if (source && !containsAddress(a.subnet, source)) return "Enter a source IPv4 address in " + a.subnet + ".";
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
  if (lists?.length !== 1 || !lists[0].entries.length) return;
  const matches = lists[0].entries.map(entry => containsAddress(entry, address));
  if (!matches.includes(undefined)) return matches.includes(true);
}

export function scheduled(rule: Rule, at: Date) {
  if (!rule.window) return true;
  const {days, start, end} = rule.window, minute = at.getUTCHours()*60 + at.getUTCMinutes(), day = at.getUTCDay();
  if (start < end) return days.includes(day) && start <= minute && minute < end;
  return start > end && ((days.includes(day) && start <= minute) || (days.includes((day+6)%7) && minute < end));
}
export function decide(d: Plan, from: string, to: string, s: Service, at=new Date(), flow?: { source: string; destination: string }): { allow: boolean; rule: number | null; why: string; maybe: number[] } {
  const wans = lines(d).map((p) => p.portId), maybe: number[] = [], net = networksOf(d).find((n) => n.id === from);
  if ((net?.role === "HOTSPOT" && to) || networksOf(d).some(n=>n.id===to&&n.role==="HOTSPOT")) return { allow: false, rule: null, why: "because guest networks never reach other networks.", maybe };
  for (const [i, r] of d.rules.entries()) {
    const service = r.protocol === "any" || (r.protocol === s.protocol && (!r.port || (!!s.port && s.port >= r.port && (s.portEnd ?? s.port) <= (r.portEnd ?? r.port))));
    if (r.off || !scheduled(r,at) || r.from !== from || (to ? r.to !== to : !wans.includes(r.to)) || !service) continue;
    const src = inList(d, r.sourceList, flow?.source), dst = inList(d, r.destinationList, flow?.destination);
    if (src === false || dst === false) continue;
    if (src === undefined || dst === undefined) { maybe.push(i); continue; }
    return { allow: r.action === "accept", rule: i, why: "", maybe };
  }
  return to ? { allow: false, rule: null, why: "because no policy allows it.", maybe } : { allow: !!net?.internet, rule: null, why: net?.internet ? "because this network may use the internet." : "because this network may not use the internet.", maybe };
}
