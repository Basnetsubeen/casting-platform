import type { PortConfig, PortsConfig, ZoneConfig } from "../types.js";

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
      content: ["[NetDev]", `Name=${name}`, "Kind=vlan", "", "[VLAN]", `Id=${vlanId}`, ""].join(
        "\n",
      ),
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

export function generateNetworkdFiles(
  config: PortsConfig,
  zones: ZoneConfig,
): NetworkdFile[] {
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
