import { createHash } from "node:crypto";
export const PORT_ROLES = [
  "WAN",
  "HOTSPOT",
  "VLAN_TRUNK",
  "CORPORATE",
  "SPARE",
  "IPTV",
  "PMS",
  "LAN",
  "MGMT",
  "PAIR",
] as const;
export type PortRole = (typeof PORT_ROLES)[number];

export const PORT_MODES = ["ACCESS", "TRUNK"] as const;
export type PortMode = (typeof PORT_MODES)[number];

/** Addresses handed out on one network. */
export interface DhcpPool {
  start: string;
  end: string;
  lease: number;
  dns?: string[];
  domain?: string;
  /** Extra settings for phones, access points and boxes, by DHCP option number. */
  options?: { code: number; value: string }[];
  /** Devices that always get the same address. */
  reserved?: { name: string; mac: string; address: string }[];
}

/** A network on a VLAN of a trunk port. Without `service` it is a TV network, as before. */
export interface VlanNetwork {
  id: number;
  subnet: string;
  name?: string;
  service?: "GUEST" | "LAN";
  internet?: boolean;
  /** Access points and switches here may ask which devices to let in (RADIUS). */
  access?: boolean;
  /** This device's own address here, which devices use as their gateway. Left out means the first one. */
  gateway?: string;
  /** More addresses this device answers on here, inside the same range. */
  also?: string[];
  /** What the whole network may use of the internet lines. Guests have `qos` instead. */
  limit?: { downKbps: number; upKbps: number };
  /** Only devices with a reserved address may connect. */
  known?: boolean;
  /** Unused ports that belong to this network. Devices on them need no VLAN number. */
  ports?: string[];
  pool?: DhcpPool;
  qos?: PortConfig["qos"];
  preAuthHttps?: string[];
  preAuthSites?: string[];
  off?: boolean;
  signIn?: boolean;
  nat?: boolean;
  dhcp?: boolean;
  relay?: string[];
}

export interface PortConfig {
  portId: string;
  name?: string;
  interfaceName: string;
  role: PortRole;
  mode: PortMode;
  vlanIds: number[];
  /** Unused ports that work as one link with this shared port. LACP uses them all; BACKUP uses one at a time. */
  bond?: { with: string[]; mode: "LACP" | "BACKUP" };
  /** The VLAN that devices on this shared port get when they send no VLAN number. */
  native?: number;
  uplink?: { target: string; port: number; weight: number; tier: number; maxMs?: number; maxJitter?: number; maxLoss?: number };
  qos?: { downKbps: number; upKbps: number; priorityKbps: number };
  preAuthHttps?: string[];
  preAuthSites?: string[];
  subnet?: string;
  tags?: VlanNetwork[];
  staticWan?: { address: string; gateway: string; dns: string[] };
  /** Dials in with a name and password. `key` names the password, which is kept elsewhere. The line's interface is then pppoe1 to pppoe6. */
  pppoe?: { user: string; key: string; dns: string[]; vlan?: number; service?: string };
  pool?: DhcpPool;
  internet?: boolean;
  access?: boolean;
  /** This device's own address here, which devices use as their gateway. Left out means the first one. */
  gateway?: string;
  /** More addresses this device answers on here, inside the same range. */
  also?: string[];
  /** What the whole network may use of the internet lines. Guests have `qos` instead. */
  limit?: { downKbps: number; upKbps: number };
  /** Only devices with a reserved address may connect. */
  known?: boolean;
  /** Turned off: nothing passes, and the settings are kept. */
  off?: boolean;
  /** False lets everyone on a guest network straight online. Left out means guests sign in. */
  signIn?: boolean;
  /** False sends a network's own addresses to the internet line. Left out means they share the line's address. */
  nat?: boolean;
  /** False hands out no addresses and keeps the range. */
  dhcp?: boolean;
  relay?: string[];
}

/** One kind of traffic. `any` has no port. */
export interface Service { protocol: "tcp" | "udp" | "any"; port?: number; portEnd?: number }

/** Days are 0 (Sunday) to 6, times are HH:MM on the hotel's clock. */
export interface Schedule { name: string; days: number[]; from: string; to: string; timeZone: string }

export interface PortsConfig {
  ports: PortConfig[];
  version?: 2;
  guestDns?: { servers?: string[]; names?: { name: string; address: string }[] };
  /** `hosts` are names on the internet. The gateway looks up their addresses itself. */
  addressLists?: { name: string; entries: string[]; six?: string[]; hosts?: string[] }[];
  /** Networks one policy can name together, as "zone:Name". Guest networks and hotel networks never share one. */
  zones?: { name: string; networks: string[] }[];
  /** Several services under one name, for policies whose protocol is "group". */
  services?: { name: string; tcp?: string[]; udp?: string[]; ping?: boolean }[];
  schedules?: Schedule[];
  dynamic?: import("./live-routing.js").Routing;
  /** `portId` is where the next router is: a port, or a VLAN network such as "vlan100". With `block` there is neither, and what goes there is dropped. */
  routes?: { name?: string; off?: boolean; block?: true; alternate?: string; portId?: string; destination: string; gateway?: string; metric: number }[];
  /** Opened on an internet port, or on one of its extra addresses, and sent to one device inside. */
  forwards?: { name: string; off?: boolean; protocol: "tcp" | "udp"; port: number; portEnd?: number; to: string; toPort: number; targetNetwork?: string; sourceList?: string; until?: number; sources?: string[]; wan?: string; address?: string }[];
  /** One device with a public address of its own, both ways. Only the ports listed answer from outside. */
  mappings?: { name: string; wan: string; address: string; to: string; tcp?: string[]; udp?: string[]; sourceList?: string; sources?: string[] }[];
  /** First match wins. Networks are named by interface: port4 or vlan120. `until` is when it ends by itself. */
  rules?: (Omit<Service, "protocol"> & { protocol: Service["protocol"] | "group"; service?: string; when?: string; until?: number; log?: boolean; protection?: "inspect" | "skip"; name?: string; off?: boolean; from: string; to: string; sourceList?: string; destinationList?: string; action: "accept" | "drop" })[];
  /** Source NAT: a network that leaves with its own public address. */
  nat?: { name: string; from: string; wan: string; address: string }[];
  /** Which internet line a network or service uses. "best" is the one that suits calls best now. `only` never falls back to another line. */
  steering?: (Partial<Service> & { name: string; from: string; destinationList?: string; sites?: string[]; wan: string; only?: boolean })[];
  /** IPv6 over one internet line. The provider gives a block and each network gets the part `id` of it, which never changes. Without `static` the block is asked for. */
  ipv6?: { wan: string; static?: { address: string; gateway: string; prefix: string }; networks: { network: string; id: number }[] };
  /** Networks whose TVs are asked which channels they still want, and channels passed to them from another network. */
  multicast?: { networks: string[]; from?: string; channels?: string[]; sources?: string[] };
  vpn?: {
    port: number;
    subnet: string;
    staff: { name: string; publicKey: string; address: string; access: string[] }[];
    sites: { name: string; publicKey: string; endpoint?: string; networks: string[]; access: string[] }[];
  };
  /** IPsec links to other makers' firewalls. `key` names the shared key, which is kept elsewhere. Without `remote` the other side connects to us. With `inside`, our own address on the link, it carries whatever is routed there. */
  tunnels?: { id: number; name: string; remote?: string; theirId?: string; ourId?: string; key: string; inside?: string; networks: string[]; access: string[] }[];
  /** Routes swapped with other routers. They hear about the networks in `share`, and only `accept` is believed from them. Keys are kept with the IPsec ones. */
  routing?: { share: string[]; accept: string[]; ospf?: { networks: string[]; area: number; /** An area that takes no routes from outside, or only passes on its own. Left out for an ordinary one. */ kind?: "stub" | "nssa"; key: string }; bgp?: { as: number; peers: { name: string; network: string; address: string; as: number; key?: string }[] } };
}

export interface HotelNetwork {
  /** Interface name, used wherever a rule names a network. */
  id: string;
  role: "HOTSPOT" | "CORPORATE" | "IPTV" | "PMS" | "LAN";
  subnet: string;
  internet: boolean;
  access: boolean;
  off: boolean;
  nat: boolean;
  dhcp: boolean;
  pool?: DhcpPool;
  gateway?: string;
  also?: string[];
  limit?: PortConfig["limit"];
  known: boolean;
}
const INSIDE = ["HOTSPOT", "CORPORATE", "IPTV", "PMS", "LAN"];
/** Every hotel network, whether it has a port of its own or shares a trunk. In port order. */
export function networks(config: Pick<PortsConfig, "ports">): HotelNetwork[] {
  const set = (n: VlanNetwork | PortConfig) => ({ internet: !!n.internet, access: !!n.access, off: !!n.off, nat: n.nat !== false, dhcp: n.dhcp !== false, pool: n.pool, known: !!n.known, ...(n.gateway && { gateway: n.gateway }), ...(n.also && { also: n.also }), ...(n.limit && { limit: n.limit }) });
  return config.ports.flatMap((p): HotelNetwork[] =>
    p.tags
      ? p.tags.map((t) => ({
          id: "vlan" + t.id, subnet: t.subnet, ...set(t),
          role: t.service === "GUEST" ? "HOTSPOT" : t.service === "LAN" ? "LAN" : "IPTV",
        }))
      : p.subnet && INSIDE.includes(p.role)
        ? [{ id: p.interfaceName, role: p.role as HotelNetwork["role"], subnet: p.subnet, ...set(p) }]
        : [],
  );
}
/** Marks a connection with its internet line, so replies and routing stay on it. */
/** The firewall set with the addresses of these names. portal-service makes the same name, and its DNS fills the set. */
export const nameSet = (sites: string[]) => "names_" + createHash("sha256").update([...new Set(sites)].sort().join()).digest("hex").slice(0, 10);
/** Lines with a limit, whose own rules step aside while it is over that limit. */
export const limited = (p?: PortConfig) => !!(p?.uplink?.maxMs || p?.uplink?.maxJitter || p?.uplink?.maxLoss);
export const LINE_MASK = "0x07000000";
/** What a policy asks of security-service for the connections it lets through (its own nft.ts). */
export const PROTECTION_MARK = { inspect: "0x08000000", skip: "0x10000000" } as const;
/** security-service puts this on connections it opens to read (its own nft.ts and `ip rule`). Only this computer can set it. */
export const OPENED_MARK = "0x20000000";
export const lineMark = (portId: string) => "0x0" + portId.slice(4) + "000000";
/** Tells a device at once that IPv6 isn't open here, so it uses IPv4 without waiting. Many ignore the ICMP answer for TCP. */
export const REFUSE_SIX = ["meta l4proto tcp reject with tcp reset", "reject with icmpv6 admin-prohibited"];
export const ipsecName = (id: number) => "ipsec" + id;
export const VPN_INTERFACE = "wg-hotel";
export const VPN_KEY = "/etc/network-config-service/vpn.key";

export interface ZoneConfig {
  guestSubnet: string;
  tvSubnetOctetPrefix: string;
  corporateSubnet: string;
}

export const PHYSICAL_PORTS: { portId: string; interfaceName: string }[] = [
  { portId: "port1", interfaceName: "port1" },
  { portId: "port2", interfaceName: "port2" },
  { portId: "port3", interfaceName: "port3" },
  { portId: "port4", interfaceName: "port4" },
  { portId: "port5", interfaceName: "port5" },
  { portId: "port6", interfaceName: "port6" },
];

/**
 * A phone or modem on USB, as a backup line. It comes and goes, so it is never counted with the jacks above, and it is
 * in the plan only while the hotel wants it. The name comes from 70-hotelgw-ports.rules.
 */
export const USB_PORT = "port7";
/**
 * Where containers on this device join its networks. A pair of virtual interfaces: this end is a shared port like any
 * other, and Docker puts containers on the VLANs of the other end. In the plan only while there is a network on it.
 */
export const APPS_PORT = "port8", APPS_LINK = "apps";

/** Fixed, so it can be printed on the box and still works when every other setting is wrong. */
export const MANAGEMENT_SUBNET = "10.254.254.0/24";

export const DEFAULT_ZONE_CONFIG: ZoneConfig = {
  guestSubnet: "10.10.20.0/24",
  tvSubnetOctetPrefix: "10.10",
  corporateSubnet: "10.10.40.0/24",
};

export function defaultPortsConfig(): PortsConfig {
  return {
    ports: [
      { portId: "port1", interfaceName: "port1", role: "WAN", mode: "ACCESS", vlanIds: [] },
      { portId: "port2", interfaceName: "port2", role: "HOTSPOT", mode: "ACCESS", vlanIds: [20] },
      { portId: "port3", interfaceName: "port3", role: "VLAN_TRUNK", mode: "TRUNK", vlanIds: [30] },
      { portId: "port4", interfaceName: "port4", role: "SPARE", mode: "ACCESS", vlanIds: [] },
      { portId: "port5", interfaceName: "port5", role: "CORPORATE", mode: "ACCESS", vlanIds: [40] },
      { portId: "port6", interfaceName: "port6", role: "SPARE", mode: "ACCESS", vlanIds: [] },
    ],
  };
}
