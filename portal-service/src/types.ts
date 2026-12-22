/** The guest network as portal-service sees it, derived from network-config-service's port roles. */
export type QoS = { downKbps: number; upKbps: number; priorityKbps: number };
export interface GuestNet {
  ifb?: string;
  wanIfs?: string[];
  qos?: QoS;
  guestIf: string;
  wanIf: string;
  gatewayIp: string;
  subnet: string;
  preAuthHttps?: string[];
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
  qos?: QoS;
  role: string;
  preAuthHttps?: string[];
  pool?: { start: string; end: string; lease: number };
  subnet?: string;
  interfaceName: string;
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
