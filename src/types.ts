export const PORT_ROLES = ["WAN", "HOTSPOT", "VLAN_TRUNK", "CORPORATE", "SPARE"] as const;
export type PortRole = (typeof PORT_ROLES)[number];

export const PORT_MODES = ["ACCESS", "TRUNK"] as const;
export type PortMode = (typeof PORT_MODES)[number];

export interface PortConfig {
  portId: string;
  interfaceName: string;
  role: PortRole;
  mode: PortMode;
  vlanIds: number[];
}

export interface PortsConfig {
  ports: PortConfig[];
}

export interface ZoneConfig {
  guestSubnet: string;
  tvSubnetOctetPrefix: string;
  corporateSubnet: string;
  gatewayOpsIp: string;
}

export const PHYSICAL_PORTS: { portId: string; interfaceName: string }[] = [
  { portId: "port1", interfaceName: "eth0" },
  { portId: "port2", interfaceName: "eth1" },
  { portId: "port3", interfaceName: "eth2" },
  { portId: "port4", interfaceName: "eth3" },
  { portId: "port5", interfaceName: "eth4" },
  { portId: "port6", interfaceName: "eth5" },
];

export const DEFAULT_ZONE_CONFIG: ZoneConfig = {
  guestSubnet: "10.10.20.0/24",
  tvSubnetOctetPrefix: "10.10",
  corporateSubnet: "10.10.40.0/24",
  gatewayOpsIp: "10.10.40.10",
};

export function defaultPortsConfig(): PortsConfig {
  return {
    ports: [
      { portId: "port1", interfaceName: "eth0", role: "WAN", mode: "ACCESS", vlanIds: [] },
      { portId: "port2", interfaceName: "eth1", role: "HOTSPOT", mode: "ACCESS", vlanIds: [20] },
      { portId: "port3", interfaceName: "eth2", role: "VLAN_TRUNK", mode: "TRUNK", vlanIds: [30] },
      { portId: "port4", interfaceName: "eth3", role: "SPARE", mode: "ACCESS", vlanIds: [] },
      { portId: "port5", interfaceName: "eth4", role: "CORPORATE", mode: "ACCESS", vlanIds: [40] },
      { portId: "port6", interfaceName: "eth5", role: "SPARE", mode: "ACCESS", vlanIds: [] },
    ],
  };
}
