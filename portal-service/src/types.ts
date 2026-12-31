/** The guest network as portal-service sees it, derived from network-config-service's port roles. */
export type QoS = { downKbps: number; upKbps: number; priorityKbps: number };
/** Hotel DNS for guests: upstream servers to use instead of the internet line's, and names only this hotel knows. */
export interface GuestDns {
  servers?: string[];
  names?: { name: string; address: string }[];
}
export interface DhcpPool {
  start: string;
  end: string;
  lease: number;
  domain?: string;
  options?: { code: number; value: string }[];
  reserved?: { name: string; mac: string; address: string }[];
}
/** A line rule of network-config-service. Only the ones that name websites concern this service. */
export interface LineRule { sites?: string[] }
export interface GuestNet {
  /** Everyone here goes straight online. */
  open?: true;
  /** Has IPv6 as well. */
  six?: true;
  /** Another server hands out addresses. */
  noDhcp?: true;
  relay?: { servers: string[]; via: string };
  lineSites?: string[][];
  extras?: Pick<DhcpPool, "domain" | "options" | "reserved">;
  ifb?: string;
  wanIfs?: string[];
  qos?: QoS;
  guestIf: string;
  wanIf: string;
  gatewayIp: string;
  subnet: string;
  preAuthHttps?: string[];
  preAuthSites?: string[];
  dns?: GuestDns;
  lease?: number;
  poolStart: string;
  poolEnd: string;
  portalUrl: string;
}

/** One signed-in device. MAC is lower-case `aa:bb:cc:dd:ee:ff`. */
export interface AllowEntry {
  mac: string;
  ip: string;
  downKbps: number;
  upKbps: number;
}

export interface PortRoleEntry {
  six?: true;
  lineSites?: string[][];
  relay?: string[];
  qos?: QoS;
  role: string;
  /** False: no sign-in page. */
  signIn?: boolean;
  /** False: no addresses are handed out. */
  dhcp?: boolean;
  preAuthHttps?: string[];
  preAuthSites?: string[];
  dns?: GuestDns;
  pool?: DhcpPool;
  subnet?: string;
  /** This device's own address there, when it isn't the first one. */
  gateway?: string;
  interfaceName: string;
  /** Networks on a shared port. Only the guest ones concern this service. */
  tags?: { id: number; service?: string; subnet: string; gateway?: string; pool?: DhcpPool; signIn?: boolean; dhcp?: boolean; relay?: string[]; qos?: QoS; preAuthHttps?: string[]; preAuthSites?: string[] }[];
}

/** Default for legacy appliances. */
export const GUEST_SUBNET = "10.10.20.0/24";
export const RESPONDER_PORT = 8080;
export const IFB = "ifb-guest";
export const STATE_DIR_DEFAULT = "/var/lib/portal-service";

/** network-config-service's defaultPortsConfig() roles, used when ports.json doesn't exist yet. */
export const DEFAULT_PORTS: PortRoleEntry[] = [
  { role: "WAN", interfaceName: "port1" },
  { role: "HOTSPOT", interfaceName: "port2" },
];
