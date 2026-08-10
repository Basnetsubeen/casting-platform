import { describe, it, expect } from "vitest";
import { defaultPortsConfig, DEFAULT_ZONE_CONFIG } from "../src/types.js";
import {
  validatePortsConfig,
  validateZoneCompatibility,
  PortsConfigValidationError,
} from "../src/validate.js";
import type { PortsConfig } from "../src/types.js";

describe("validatePortsConfig", () => {
  it("accepts the default config", () => {
    expect(() => validatePortsConfig(defaultPortsConfig())).not.toThrow();
  });

  it("rejects a config with zero WAN ports", () => {
    const config = defaultPortsConfig();
    config.ports[0] = { ...config.ports[0], role: "SPARE", mode: "ACCESS", vlanIds: [] };
    expect(() => validatePortsConfig(config)).toThrow(PortsConfigValidationError);
  });

  it("rejects a config with two WAN ports", () => {
    const config = defaultPortsConfig();
    config.ports[3] = { ...config.ports[3], role: "WAN", mode: "ACCESS", vlanIds: [] };
    expect(() => validatePortsConfig(config)).toThrow(/exactly 1 port with role WAN/);
  });

  it("rejects an ACCESS-mode HOTSPOT port with zero VLAN IDs", () => {
    const config = defaultPortsConfig();
    const hotspot = config.ports.find((p) => p.role === "HOTSPOT")!;
    hotspot.vlanIds = [];
    expect(() => validatePortsConfig(config)).toThrow(/requires between 1 and 1 VLAN/);
  });

  it("rejects a VLAN_TRUNK port in ACCESS mode", () => {
    const config = defaultPortsConfig();
    const trunk = config.ports.find((p) => p.role === "VLAN_TRUNK")!;
    trunk.mode = "ACCESS";
    expect(() => validatePortsConfig(config)).toThrow(/requires mode TRUNK/);
  });

  it("rejects the same VLAN ID assigned to two different ports", () => {
    const config = defaultPortsConfig();
    const hotspot = config.ports.find((p) => p.role === "HOTSPOT")!;
    const corporate = config.ports.find((p) => p.role === "CORPORATE")!;
    corporate.vlanIds = [...hotspot.vlanIds];
    expect(() => validatePortsConfig(config)).toThrow(/assigned to more than one port/);
  });

  it("rejects duplicate VLAN IDs within the same port", () => {
    const config = defaultPortsConfig();
    const trunk = config.ports.find((p) => p.role === "VLAN_TRUNK")!;
    trunk.vlanIds = [30, 30];
    expect(() => validatePortsConfig(config)).toThrow(/duplicate VLAN IDs within the same port/);
  });

  it("rejects a config that does not have exactly 6 ports", () => {
    const config: PortsConfig = { ports: defaultPortsConfig().ports.slice(0, 5) };
    expect(() => validatePortsConfig(config)).toThrow(/exactly 6 ports/);
  });

  it("rejects a config with two HOTSPOT ports", () => {
    const config = defaultPortsConfig();
    config.ports[3] = { ...config.ports[3], role: "HOTSPOT", mode: "ACCESS", vlanIds: [99] };
    expect(() => validatePortsConfig(config)).toThrow(/exactly 1 port with role HOTSPOT/);
  });

  it("rejects a config with two VLAN_TRUNK ports", () => {
    const config = defaultPortsConfig();
    config.ports[3] = { ...config.ports[3], role: "VLAN_TRUNK", mode: "TRUNK", vlanIds: [99] };
    expect(() => validatePortsConfig(config)).toThrow(/exactly 1 port with role VLAN_TRUNK/);
  });

  it("rejects a config with two CORPORATE ports", () => {
    const config = defaultPortsConfig();
    config.ports[3] = { ...config.ports[3], role: "CORPORATE", mode: "ACCESS", vlanIds: [99] };
    expect(() => validatePortsConfig(config)).toThrow(/exactly 1 port with role CORPORATE/);
  });
});

describe("validateZoneCompatibility", () => {
  it("accepts the default config", () => {
    expect(() =>
      validateZoneCompatibility(defaultPortsConfig(), DEFAULT_ZONE_CONFIG),
    ).not.toThrow();
  });

  it("rejects a TV VLAN colliding with the guest subnet octet", () => {
    const config = defaultPortsConfig();
    const trunk = config.ports.find((p) => p.role === "VLAN_TRUNK")!;
    trunk.vlanIds = [20];
    expect(() => validateZoneCompatibility(config, DEFAULT_ZONE_CONFIG)).toThrow(
      /collides with the Guest subnet/,
    );
  });

  it("rejects a TV VLAN colliding with the corporate subnet octet", () => {
    const config = defaultPortsConfig();
    const trunk = config.ports.find((p) => p.role === "VLAN_TRUNK")!;
    trunk.vlanIds = [40];
    expect(() => validateZoneCompatibility(config, DEFAULT_ZONE_CONFIG)).toThrow(
      /collides with the Corporate subnet/,
    );
  });

  it("rejects a TV VLAN ID greater than 255", () => {
    const config = defaultPortsConfig();
    const trunk = config.ports.find((p) => p.role === "VLAN_TRUNK")!;
    trunk.vlanIds = [300];
    expect(() => validateZoneCompatibility(config, DEFAULT_ZONE_CONFIG)).toThrow(
      /must be 1-255/,
    );
  });
});
