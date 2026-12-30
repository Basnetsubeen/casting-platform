export interface PortEntry {
  role: string;
  interfaceName: string;
  name?: string;
  subnet?: string;
  pool?: { start: string; end: string };
  dhcp?: boolean;
  vlanIds?: number[];
  tags?: { id: number; subnet: string; service?: string; name?: string; dhcp?: boolean; pool?: { start: string; end: string } }[];
}
/** One hotel network whose internet traffic can be inspected. The id is its interface name. */
export interface Network { id: string; role: string; subnet: string; name?: string;
  /** Set while SSL inspection is on here: this network's addresses on the loopback interface. */
  inner?: string;
  /** Its IPv6 networks now. The provider can change them. */
  six?: string[];
  /** Addresses given out automatically. */
  pool?: { start: string; end: string };
  /** The gateway hands out no addresses here, so another server has to. */
  otherDhcp?: true }

/** All addresses of a network's devices, as the engine's rules write them. */
export const homeOf = (n: Network) => (n.inner || n.six ? `[${[n.subnet, ...(n.inner ? [n.inner] : []), ...(n.six ?? [])].join(",")}]` : n.subnet);

/** Only networks whose devices belong to the hotel. A guest's own traffic is never opened, whatever the request says. */
export const mayOpen = (n: Network) => (n.role === "CORPORATE" || n.role === "LAN") && Number(n.subnet.split("/")[1]) >= 16;

/** network-config-service's defaults, used when ports.json or a subnet is missing. */
export const DEFAULT_PORTS: PortEntry[] = [
  { role: "WAN", interfaceName: "port1" },
  { role: "HOTSPOT", interfaceName: "port2" },
  { role: "VLAN_TRUNK", interfaceName: "port3", vlanIds: [30] },
  { role: "CORPORATE", interfaceName: "port5" },
];
const DEFAULT_SUBNET: Record<string, string> = { HOTSPOT: "10.10.20.0/24", CORPORATE: "10.10.40.0/24" };

/** Guests always get addresses from the gateway unless that is switched off. Elsewhere it needs a range as well. */
const given = ({ pool, dhcp }: Pick<PortEntry, "pool" | "dhcp">, guests: boolean): Pick<Network, "pool" | "otherDhcp"> =>
  dhcp === false || (!guests && !pool) ? { otherDhcp: true } : pool ? { pool: { start: pool.start, end: pool.end } } : {};

export function networksOf(ports: PortEntry[]): { networks: Network[]; wans: string[] } {
  return {
    wans: ports.filter((p) => p.role === "WAN").map((p) => p.interfaceName),
    networks: ports.flatMap((p): Network[] => {
      if (p.role === "VLAN_TRUNK")
        return (p.tags ?? (p.vlanIds ?? []).map((id): NonNullable<PortEntry["tags"]>[number] => ({ id, subnet: `10.10.${id}.0/24` })))
          .map((t) => ({ id: "vlan" + t.id, role: t.service === "GUEST" ? "HOTSPOT" : t.service === "LAN" ? "LAN" : p.role, subnet: t.subnet, ...(t.name ? { name: t.name } : {}), ...given(t, t.service === "GUEST") }));
      const subnet = p.subnet ?? DEFAULT_SUBNET[p.role];
      return p.role === "WAN" || p.role === "SPARE" || !subnet ? [] : [{ id: p.interfaceName, role: p.role, subnet, ...(p.name ? { name: p.name } : {}), ...given(p, p.role === "HOTSPOT") }];
    }),
  };
}
