import { checkPlan } from "./plan.js";
import type { PortConfig, PortsConfig, ZoneConfig } from "./types.js";

export class PortsConfigValidationError extends Error {
  public readonly issues: string[];

  constructor(issues: string[]) {
    super(`Invalid ports config: ${issues.join("; ")}`);
    this.name = "PortsConfigValidationError";
    this.issues = issues;
  }
}

const EXPECTED_MODE: Record<PortConfig["role"], PortConfig["mode"]> = {
  LAN: "ACCESS",
  PMS: "ACCESS",
  IPTV: "ACCESS",
  WAN: "ACCESS",
  HOTSPOT: "ACCESS",
  CORPORATE: "ACCESS",
  SPARE: "ACCESS",
  MGMT: "ACCESS",
  PAIR: "ACCESS",
  VLAN_TRUNK: "TRUNK",
};

function expectedVlanCount(role: PortConfig["role"]): { min: number; max: number } {
  switch (role) {
    case "WAN":
    case "PMS":
    case "LAN":
    case "IPTV":
    case "SPARE":
    case "MGMT":
    case "PAIR":
      return { min: 0, max: 0 };
    case "HOTSPOT":
    case "CORPORATE":
      return { min: 1, max: 1 };
    case "VLAN_TRUNK":
      return { min: 1, max: Infinity };
  }
}

export function validatePortsConfig(config: PortsConfig): void {
  const issues: string[] = [];

  if (config.version === 2) {
    const errors = checkPlan(config);
    if (errors.length) throw new PortsConfigValidationError(errors);
    return;
  }
  if (
    config.version !== undefined ||
    config.addressLists ||
    config.guestDns ||
    config.routes ||
    config.rules ||
    config.ports.some(
      (p) =>
        p.uplink ||
        p.qos ||
        p.preAuthHttps ||
        p.preAuthSites ||
        p.subnet ||
        p.tags ||
        p.pool ||
        p.staticWan ||
        p.pppoe ||
        p.internet !== undefined,
    )
  )
    issues.push("Advanced settings require version 2");
  if (config.ports.some((p) => !["WAN", "HOTSPOT", "CORPORATE", "VLAN_TRUNK", "SPARE"].includes(p.role)))
    issues.push("Invalid legacy port role");
  if (config.ports.length !== 6) {
    issues.push(`expected exactly 6 ports, got ${config.ports.length}`);
  }

  const seenPortIds = new Set<string>();
  const seenInterfaces = new Set<string>();
  const seenVlanIds = new Set<number>();
  const roleCounts: Partial<Record<PortConfig["role"], number>> = {};

  for (const port of config.ports) {
    if (seenPortIds.has(port.portId)) issues.push(`duplicate portId: ${port.portId}`);
    seenPortIds.add(port.portId);

    if (seenInterfaces.has(port.interfaceName)) {
      issues.push(`duplicate interfaceName: ${port.interfaceName}`);
    }
    seenInterfaces.add(port.interfaceName);

    roleCounts[port.role] = (roleCounts[port.role] ?? 0) + 1;

    const expectedMode = EXPECTED_MODE[port.role];
    if (port.mode !== expectedMode) {
      issues.push(`${port.portId}: role ${port.role} requires mode ${expectedMode}, got ${port.mode}`);
    }

    const { min, max } = expectedVlanCount(port.role);
    if (port.vlanIds.length < min || port.vlanIds.length > max) {
      issues.push(
        `${port.portId}: role ${port.role} requires between ${min} and ${
          max === Infinity ? "unlimited" : max
        } VLAN ID(s), got ${port.vlanIds.length}`,
      );
    }

    const uniqueOwnVlans = new Set(port.vlanIds);
    if (uniqueOwnVlans.size !== port.vlanIds.length) {
      issues.push(`${port.portId}: duplicate VLAN IDs within the same port`);
    }

    for (const vlanId of port.vlanIds) {
      if (seenVlanIds.has(vlanId)) {
        issues.push(`VLAN ID ${vlanId} is assigned to more than one port`);
      }
      seenVlanIds.add(vlanId);
    }
  }

  const REQUIRED_UNIQUE_ROLES: PortConfig["role"][] = ["WAN", "HOTSPOT", "VLAN_TRUNK", "CORPORATE"];
  for (const role of REQUIRED_UNIQUE_ROLES) {
    const count = roleCounts[role] ?? 0;
    if (count !== 1) {
      issues.push(`expected exactly 1 port with role ${role}, got ${count}`);
    }
  }

  if (issues.length > 0) {
    throw new PortsConfigValidationError(issues);
  }
}

export function validateZoneCompatibility(config: PortsConfig, zones: ZoneConfig): void {
  const issues: string[] = [];
  if (config.version === 2) return;
  const guestOctet = Number(zones.guestSubnet.split(".")[2]);
  const corporateOctet = Number(zones.corporateSubnet.split(".")[2]);
  const trunkPorts = config.ports.filter((p) => p.role === "VLAN_TRUNK");
  for (const port of trunkPorts) {
    for (const vlanId of port.vlanIds) {
      if (vlanId < 1 || vlanId > 255) {
        issues.push(`${port.portId}: VLAN ID ${vlanId} cannot form a valid TV subnet octet (must be 1-255)`);
      }
      if (vlanId === guestOctet) {
        issues.push(
          `${port.portId}: VLAN ID ${vlanId} collides with the Guest subnet (${zones.guestSubnet})`,
        );
      }
      if (vlanId === corporateOctet) {
        issues.push(
          `${port.portId}: VLAN ID ${vlanId} collides with the Corporate subnet (${zones.corporateSubnet})`,
        );
      }
    }
  }
  if (issues.length > 0) {
    throw new PortsConfigValidationError(issues);
  }
}
