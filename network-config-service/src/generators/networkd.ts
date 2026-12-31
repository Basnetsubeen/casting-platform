import { DHCP_OPTIONS, dotted, listOf, numberOf, range, vendorFields } from "../plan.js";
import { bridged, cable, trunkDevice } from "../bonds.js";
import { sixFiles } from "../ipv6.js";
import { MANAGEMENT_SUBNET, APPS_LINK, APPS_PORT, ipsecName, USB_PORT, VPN_INTERFACE, VPN_KEY, type DhcpPool, type PortsConfig, type PortConfig, type ZoneConfig } from "../types.js";

export interface NetworkdFile {
  filename: string;
  content: string;
}

function firstHostAddress(subnetCidr: string): string {
  const [network, prefix] = subnetCidr.split("/");
  const octets = network.split(".");
  octets[3] = "1";
  return `${octets.join(".")}/${prefix}`;
}

function tvSubnetForVlan(zones: ZoneConfig, vlanId: number): string {
  return `${zones.tvSubnetOctetPrefix}.${vlanId}.0/24`;
}

function accessPortNetworkFile(port: PortConfig, zones: ZoneConfig): NetworkdFile {
  const lines = ["[Match]", `Name=${port.interfaceName}`, "", "[Network]"];

  if (port.role === "WAN") {
    lines.push("DHCP=yes");
    lines.push("IPForward=yes");
  } else if (port.role === "SPARE") {
    lines.push("# Spare port: link brought up, no address until a role is chosen");
    lines.push("LinkLocalAddressing=no");
  } else {
    const subnet = port.role === "HOTSPOT" ? zones.guestSubnet : zones.corporateSubnet;
    lines.push(`Address=${firstHostAddress(subnet)}`);
    lines.push("IPForward=yes");
  }

  lines.push("");
  return { filename: `10-${port.interfaceName}.network`, content: lines.join("\n") };
}

function trunkPortFiles(port: PortConfig, zones: ZoneConfig): NetworkdFile[] {
  const files: NetworkdFile[] = [];
  const vlanNames = port.vlanIds.map((id) => `vlan${id}`);

  files.push({
    filename: `10-${port.interfaceName}.network`,
    content: [
      "[Match]",
      `Name=${port.interfaceName}`,
      "",
      "[Network]",
      ...vlanNames.map((name) => `VLAN=${name}`),
      "",
    ].join("\n"),
  });

  for (const vlanId of port.vlanIds) {
    const name = `vlan${vlanId}`;
    files.push({
      filename: `20-${name}.netdev`,
      content: ["[NetDev]", `Name=${name}`, "Kind=vlan", "", "[VLAN]", `Id=${vlanId}`, ""].join("\n"),
    });
    files.push({
      filename: `20-${name}.network`,
      content: [
        "[Match]",
        `Name=${name}`,
        "",
        "[Network]",
        `Address=${firstHostAddress(tvSubnetForVlan(zones, vlanId))}`,
        "IPForward=yes",
        "",
      ].join("\n"),
    });
  }

  return files;
}

const escaped = (bytes: number[]) => bytes.map((b) => "\\x" + b.toString(16).padStart(2, "0")).join("");
/** networkd takes one typed value per option, so address lists go in as escaped bytes. */
function sendOption({ code, value }: { code: number; value: string }): string[] {
  const kind = DHCP_OPTIONS[code];
  if (kind === "text") return [`SendOption=${code}:string:${value}`];
  if (kind === "addresses") return [`SendOption=${code}:string:` + escaped(listOf(value).flatMap((v) => v.split(".").map(Number)))];
  // Never SendOption=43: networkd 252 crashes on the first DHCP request, and every network with it.
  return vendorFields(value)!.map(([field, data]) => `SendVendorOption=${field}:string:` + escaped(data));
}
function dhcpServer(subnet: string, { pool, dhcp, off }: Pick<PortConfig, "pool" | "dhcp" | "off">): string[] {
  if (!pool || dhcp === false || off) return [];
  const start = numberOf(pool.start);
  return [
    "DHCPServer=yes",
    "",
    "[DHCPServer]",
    "PoolOffset=" + (start - range(subnet).start),
    "PoolSize=" + (numberOf(pool.end) - start + 1),
    "DefaultLeaseTimeSec=" + pool.lease,
    "MaxLeaseTimeSec=" + pool.lease,
    ...(pool.dns ?? []).map((v) => "DNS=" + v),
    ...(pool.domain ? ["SendOption=15:string:" + pool.domain] : []),
    ...(pool.options ?? []).flatMap(sendOption),
    ...(pool.reserved ?? []).flatMap((d) => ["", "[DHCPServerStaticLease]", "MACAddress=" + d.mac, "Address=" + d.address]),
  ];
}

/** Public addresses used by address translation, which the line has to answer for. */
function extraAddresses(config: PortsConfig, wan: PortConfig): string[] {
  const [own, bits] = wan.staticWan!.address.split("/");
  const first = config.ports.find((p) => p.role === "WAN")?.portId;
  const used = [...(config.nat ?? []), ...(config.mappings ?? []), ...(config.forwards ?? [])].flatMap((r) => (r.address && (r.wan ?? first) === wan.portId ? [r.address] : []));
  return [...new Set(used)].filter((a) => a !== own).map((a) => "Address=" + a + "/" + bits);
}

function vpnFiles({ vpn }: PortsConfig): NetworkdFile[] {
  if (!vpn) return [];
  const { start, bits } = range(vpn.subnet);
  const peer = (publicKey: string, allowed: string[], endpoint?: string) => [
    "", "[WireGuardPeer]", "PublicKey=" + publicKey, ...allowed.map((v) => "AllowedIPs=" + v),
    ...(endpoint ? ["Endpoint=" + endpoint, "PersistentKeepalive=25"] : []),
  ];
  return [
    {
      filename: `30-${VPN_INTERFACE}.netdev`,
      content: [
        "[NetDev]", "Name=" + VPN_INTERFACE, "Kind=wireguard", "", "[WireGuard]", "PrivateKeyFile=" + VPN_KEY, "ListenPort=" + vpn.port,
        ...vpn.staff.flatMap((p) => peer(p.publicKey, [p.address + "/32"])),
        ...vpn.sites.flatMap((p) => peer(p.publicKey, p.networks, p.endpoint)),
        "",
      ].join("\n"),
    },
    {
      filename: `30-${VPN_INTERFACE}.network`,
      content: [
        "[Match]", "Name=" + VPN_INTERFACE, "", "[Network]", "Address=" + dotted(start + 1) + "/" + bits, "IPForward=ipv4",
        ...vpn.sites.flatMap((p) => p.networks).flatMap((v) => ["", "[Route]", "Destination=" + v, "Scope=link"]),
        "",
      ].join("\n"),
    },
  ];
}

/** One interface for each link, so routes and firewall rules name it like any other. */
const tunnelFiles = ({ tunnels = [] }: PortsConfig): NetworkdFile[] =>
  tunnels.flatMap((t) => [
    { filename: `35-${ipsecName(t.id)}.netdev`, content: ["[NetDev]", "Name=" + ipsecName(t.id), "Kind=xfrm", "MTUBytes=1400", "", "[Xfrm]", "InterfaceId=" + (1000 + t.id), "Independent=yes", ""].join("\n") },
    { filename: `35-${ipsecName(t.id)}.network`, content: ["[Match]", "Name=" + ipsecName(t.id), "", "[Network]", "LinkLocalAddressing=no", "IPForward=ipv4", ...(t.inside ? ["Address=" + t.inside] : []), ...t.networks.flatMap((v) => ["", "[Route]", "Destination=" + v, "Scope=link"]), ""].join("\n") },
  ]);

/** Routes that lead nowhere. */
export const BLOCKS = "10-lo.network";

export function generateNetworkdFiles(config: PortsConfig, zones: ZoneConfig): NetworkdFile[] {
  const joinedTo = (id: string) => config.ports.find((p) => p.bond && (p.portId === id || p.bond.with.includes(id)));
  const routesOn = (name: string) => (config.routes ?? []).filter((r) => r.portId === name && !r.off).flatMap((route) => ["", "[Route]", "Destination=" + route.destination,
    ...(route.alternate ? [route.gateway!, route.alternate].map((hop) => "MultiPathRoute=" + hop + "@" + name + " 1") : ["Gateway=" + route.gateway]), "Metric=" + route.metric]);
  /** The network that uses this port as one more socket. */
  const lentTo = (id: string) => config.ports.flatMap((port) => (port.tags ?? []).filter((t) => t.ports?.includes(id)).map((t) => ({ port, tag: t.id })))[0];
  /** Joins a cable to the switch inside this device. `plain` is where devices without a VLAN number go. */
  const inSwitch = (port: PortConfig, ids: number[], plain?: number) =>
    ["Bridge=" + trunkDevice(port), ...ids.flatMap((id) => ["", "[BridgeVLAN]", "VLAN=" + id, ...(id === plain ? ["PVID=" + id, "EgressUntagged=" + id] : [])])];
  // Not on a port, so a cable that comes out doesn't open the way again.
  const blocked = (config.routes ?? []).filter((r) => r.block && !r.off), blocks: NetworkdFile[] = !blocked.length ? [] : [{ filename: BLOCKS, content: ["[Match]", "Name=lo", "", "[Network]", "LinkLocalAddressing=no", "IPv6AcceptRA=no",
    ...blocked.flatMap((r) => ["", "[Route]", "Destination=" + r.destination, "Type=blackhole", "Metric=" + r.metric]), ""].join("\n") }];
  if (config.version === 2)
    // An adapter nobody chose is held closed, which also drops the address it had while it was a line.
    return sixFiles(config, [...blocks, ...(config.ports.some((p) => p.portId === USB_PORT) ? [] : [{ filename: `10-${USB_PORT}.network`, content: ["[Match]", "Name=" + USB_PORT, "", "[Network]", "LinkLocalAddressing=no", "IPv6AcceptRA=no", ""].join("\n") }]), ...config.ports.flatMap((port) => {
      const name = port.portId;
      // LLDP only listens. It tells staff which switch and socket each cable goes to.
      const lines = ["[Match]", "Name=" + name, "", "[Network]", "LLDP=yes", "LinkLocalAddressing=no", "IPv6AcceptRA=no"];
      const files: NetworkdFile[] = name !== APPS_PORT ? [] : [
        { filename: `10-${APPS_PORT}.netdev`, content: ["[NetDev]", "Name=" + APPS_PORT, "Kind=veth", "", "[Peer]", "Name=" + APPS_LINK, ""].join("\n") },
        { filename: `10-${APPS_LINK}.network`, content: ["[Match]", "Name=" + APPS_LINK, "", "[Network]", "LinkLocalAddressing=no", "IPv6AcceptRA=no", ""].join("\n") },
      ];
      const lan = (cidr: string, { gateway, also = [] }: { gateway?: string; also?: string[] }) => {
        const { start, bits } = range(cidr);
        return ["Address=" + (gateway ?? dotted(start + 1)) + "/" + bits, ...also.map((v) => "Address=" + v + "/32"), "IPForward=ipv4"];
      };
      if (port.role === "WAN") {
        if (port.staticWan)
          lines.push(
            "Address=" + port.staticWan.address,
            ...extraAddresses(config, port),
            ...(port.uplink ? [] : ["Gateway=" + port.staticWan.gateway]),
            ...port.staticWan.dns.map((v) => "DNS=" + v),
          );
        else if (port.pppoe?.vlan) {
          const line = "line" + name.slice(4);
          lines.push("VLAN=" + line);
          files.push(
            { filename: "20-" + line + ".netdev", content: ["[NetDev]", "Name=" + line, "Kind=vlan", "", "[VLAN]", "Id=" + port.pppoe.vlan, ""].join("\n") },
            { filename: "20-" + line + ".network", content: ["[Match]", "Name=" + line, "", "[Network]", "LinkLocalAddressing=no", "IPv6AcceptRA=no", ""].join("\n") },
          );
        } else if (!port.pppoe) lines.push("DHCP=ipv4");
        lines.push("IPForward=ipv4");
        // With several lines, each default route stays in a table of its own and uplinks.ts chooses between them.
        const own = port.uplink ? "Table=" + (12400 + Number(name.slice(4))) : null;
        if (own && !port.staticWan && !port.pppoe) lines.push("", "[DHCPv4]", "Route" + own);
        if (port.pppoe)
          files.push({
            filename: "10-" + port.interfaceName + ".network",
            // pppd sets the address. networkd leaves it alone and adds the route.
            content: ["[Match]", "Name=" + port.interfaceName, "", "[Network]", "LinkLocalAddressing=no", "IPv6AcceptRA=no", "KeepConfiguration=static", "IPForward=ipv4", ...port.pppoe.dns.map((v) => "DNS=" + v),
              "", "[Route]", "Destination=0.0.0.0/0", "Scope=link", ...(own ? [own] : []), ""].join("\n"),
          });
        // Bind each health check to its provider even when the main default has failed over.
        if (port.uplink && port.staticWan) {
          const table = 12400 + Number(name.slice(4));
          lines.push(
            "",
            "[Route]",
            "Destination=0.0.0.0/0",
            "Gateway=" + port.staticWan.gateway,
            "GatewayOnLink=yes",
            "Table=" + table,
            "",
            "[RoutingPolicyRule]",
            "From=" + port.staticWan.address.split("/")[0] + "/32",
            "To=" + port.uplink.target + "/32",
            "Priority=" + table,
            "Table=" + table,
          );
        }
      }
      if (port.subnet) lines.push(...lan(port.subnet, port));
      // A joined port only lends its cable. The VLANs sit on the link made of all of them.
      const vlans: string[] = [], joined = joinedTo(port.portId);
      if (joined) lines.push("Bond=" + cable(joined));
      const own = lentTo(port.portId);
      if (own) lines.push(...inSwitch(own.port, [own.tag], own.tag));
      // No router or DNS is offered, so a laptop plugged in here keeps its own internet.
      if (port.role === "MGMT")
        lines.push(
          "Address=" + dotted(range(MANAGEMENT_SUBNET).start + 1) + "/24",
          "ConfigureWithoutCarrier=yes",
          "DHCPServer=yes",
          "",
          "[DHCPServer]",
          "PoolOffset=10",
          "PoolSize=40",
          "EmitRouter=no",
          "EmitDNS=no",
        );
      for (const tag of port.tags ?? []) {
        const vlan = "vlan" + tag.id;
        (joined || bridged(port) ? vlans : lines).push("VLAN=" + vlan);
        files.push({
          filename: "20-" + vlan + ".netdev",
          content: ["[NetDev]", "Name=" + vlan, "Kind=vlan", "", "[VLAN]", "Id=" + tag.id, ""].join("\n"),
        });
        files.push({
          filename: "20-" + vlan + ".network",
          content: [
            "[Match]",
            "Name=" + vlan,
            "",
            "[Network]",
            "LinkLocalAddressing=no",
            "IPv6AcceptRA=no",
            ...lan(tag.subnet, tag),
            ...(tag.service === "GUEST" ? [] : dhcpServer(tag.subnet, tag)),
            ...routesOn(vlan),
            "",
          ].join("\n"),
        });
      }
      const members = bridged(port) ? inSwitch(port, port.vlanIds, port.native) : [];
      if (bridged(port)) {
        const link = trunkDevice(port);
        if (!port.bond) lines.push(...members);
        files.push(
          // It speaks spanning tree, so two cables to one switch can't make a loop. It never asks to be in charge.
          { filename: "15-" + link + ".netdev", content: ["[NetDev]", "Name=" + link, "Kind=bridge", "", "[Bridge]", "DefaultPVID=none", "VLANFiltering=yes", "STP=yes", "ForwardDelaySec=4", "Priority=61440", "MulticastSnooping=no", ""].join("\n") },
          { filename: "15-" + link + ".network", content: ["[Match]", "Name=" + link, "", "[Network]", "LinkLocalAddressing=no", "IPv6AcceptRA=no", ...vlans, ...port.vlanIds.flatMap((id) => ["", "[BridgeVLAN]", "VLAN=" + id]), ""].join("\n") },
        );
      }
      if (port.bond) {
        const link = cable(port);
        const mode = port.bond.mode === "LACP" ? ["Mode=802.3ad", "LACPTransmitRate=fast", "TransmitHashPolicy=layer3+4"] : ["Mode=active-backup"];
        files.push(
          { filename: "15-" + link + ".netdev", content: ["[NetDev]", "Name=" + link, "Kind=bond", "", "[Bond]", ...mode, "MIIMonitorSec=100ms", ""].join("\n") },
          { filename: "15-" + link + ".network", content: ["[Match]", "Name=" + link, "", "[Network]", "LinkLocalAddressing=no", "IPv6AcceptRA=no", ...(bridged(port) ? members : vlans), ""].join("\n") },
        );
      }
      if (port.subnet && port.role !== "HOTSPOT") lines.push(...dhcpServer(port.subnet, port));
      lines.push(...routesOn(name));
      return [{ filename: "10-" + name + ".network", content: [...lines, ""].join("\n") }, ...files];
    }), ...vpnFiles(config), ...tunnelFiles(config)]);
  const files: NetworkdFile[] = [];

  for (const port of config.ports) {
    if (port.role === "VLAN_TRUNK") {
      files.push(...trunkPortFiles(port, zones));
    } else {
      files.push(accessPortNetworkFile(port, zones));
    }
  }

  return files;
}
