import { dotted, numberOf, range } from "../plan.js";
import { MANAGEMENT_SUBNET, type PortConfig, type PortsConfig, type ZoneConfig } from "../types.js";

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

export function generateNetworkdFiles(config: PortsConfig, zones: ZoneConfig): NetworkdFile[] {
  if (config.version === 2)
    return config.ports.flatMap((port) => {
      const name = port.interfaceName;
      // LLDP only listens. It tells staff which switch and socket each cable goes to.
      const lines = ["[Match]", "Name=" + name, "", "[Network]", "LLDP=yes", "LinkLocalAddressing=no", "IPv6AcceptRA=no"];
      const files: NetworkdFile[] = [];
      const lan = (cidr: string) => {
        const { start, bits } = range(cidr);
        return ["Address=" + dotted(start + 1) + "/" + bits, "IPForward=ipv4"];
      };
      if (port.role === "WAN") {
        if (port.staticWan)
          lines.push(
            "Address=" + port.staticWan.address,
            ...(port.uplink ? [] : ["Gateway=" + port.staticWan.gateway]),
            ...port.staticWan.dns.map((v) => "DNS=" + v),
          );
        else lines.push("DHCP=ipv4");
        lines.push("IPForward=ipv4");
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
      const dhcp = (subnet: string, pool?: PortConfig["pool"]) => {
        if (!pool) return [];
        const start = numberOf(pool.start);
        return [
          "DHCPServer=yes",
          "",
          "[DHCPServer]",
          "PoolOffset=" + (start - range(subnet).start),
          "PoolSize=" + (numberOf(pool.end) - start + 1),
          "DefaultLeaseTimeSec=" + pool.lease,
          "MaxLeaseTimeSec=" + pool.lease,
        ];
      };
      if (port.subnet) lines.push(...lan(port.subnet));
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
        lines.push("VLAN=" + vlan);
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
            ...lan(tag.subnet),
            ...dhcp(tag.subnet, tag.pool),
            "",
          ].join("\n"),
        });
      }
      if (port.subnet && port.role !== "HOTSPOT") lines.push(...dhcp(port.subnet, port.pool));
      for (const route of config.routes ?? [])
        if (route.portId === name)
          lines.push(
            "",
            "[Route]",
            "Destination=" + route.destination,
            ...(route.alternate
              ? [route.gateway, route.alternate].map((hop) => "MultiPathRoute=" + hop + "@" + name + " 1")
              : ["Gateway=" + route.gateway]),
            "Metric=" + route.metric,
          );
      return [{ filename: "10-" + name + ".network", content: [...lines, ""].join("\n") }, ...files];
    });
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
