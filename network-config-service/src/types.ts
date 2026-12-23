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
] as const;
export type PortRole = (typeof PORT_ROLES)[number];

export const PORT_MODES = ["ACCESS", "TRUNK"] as const;
export type PortMode = (typeof PORT_MODES)[number];

export interface PortConfig {
  portId: string;
  interfaceName: string;
  role: PortRole;
  mode: PortMode;
  vlanIds: number[];
  uplink?: { target: string; port: number; weight: number; tier: number };
  qos?: { downKbps: number; upKbps: number; priorityKbps: number };
  preAuthHttps?: string[];
  preAuthSites?: string[];
  subnet?: string;
  tags?: { id: number; subnet: string; pool?: { start: string; end: string; lease: number } }[];
  staticWan?: { address: string; gateway: string; dns: string[] };
  pool?: { start: string; end: string; lease: number };
  internet?: boolean;
}

export interface PortsConfig {
  ports: PortConfig[];
  version?: 2;
  guestDns?: { servers?: string[]; names?: { name: string; address: string }[] };
  addressLists?: { name: string; entries: string[] }[];
  routes?: { alternate?: string; portId: string; destination: string; gateway: string; metric: number }[];
  /** Opened on the internet port and sent to one device inside. */
  forwards?: { name: string; protocol: "tcp" | "udp"; port: number; to: string; toPort: number; sources?: string[] }[];
  rules?: {
    destinationList?: string;
    from: string;
    to: string;
    protocol: "tcp" | "udp";
    port: number;
    action: "accept" | "drop";
  }[];
}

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
