import { describe, it, expect } from "vitest";
import { generateNetworkdFiles } from "../../src/generators/networkd.js";
import { defaultPortsConfig, DEFAULT_ZONE_CONFIG } from "../../src/types.js";

describe("generateNetworkdFiles", () => {
  it("gives the WAN port a DHCP .network file", () => {
    const files = generateNetworkdFiles(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    const wanFile = files.find((f) => f.filename === "10-port1.network");
    expect(wanFile).toBeDefined();
    expect(wanFile!.content).toContain("Name=port1");
    expect(wanFile!.content).toContain("DHCP=yes");
    expect(wanFile!.content).toContain("IPForward=yes");
  });

  it("gives an ACCESS port (HOTSPOT) a static address in its zone subnet", () => {
    const files = generateNetworkdFiles(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    const hotspotFile = files.find((f) => f.filename === "10-port2.network");
    expect(hotspotFile).toBeDefined();
    expect(hotspotFile!.content).toContain("Address=10.10.20.1/24");
  });

  it("sets IPForward=yes on the HOTSPOT port, since it is a routed LAN interface", () => {
    const files = generateNetworkdFiles(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    const hotspotFile = files.find((f) => f.filename === "10-port2.network");
    expect(hotspotFile!.content).toContain("IPForward=yes");
  });

  it("sets IPForward=yes on each per-VLAN .network file on a TRUNK port", () => {
    const config = defaultPortsConfig();
    const trunk = config.ports.find((p) => p.role === "VLAN_TRUNK")!;
    trunk.vlanIds = [30, 31];

    const files = generateNetworkdFiles(config, DEFAULT_ZONE_CONFIG);

    const network30 = files.find((f) => f.filename === "20-vlan30.network");
    expect(network30!.content).toContain("IPForward=yes");

    const network31 = files.find((f) => f.filename === "20-vlan31.network");
    expect(network31!.content).toContain("IPForward=yes");
  });

  it("creates a VLAN netdev + network pair for each VLAN on a TRUNK port", () => {
    const config = defaultPortsConfig();
    const trunk = config.ports.find((p) => p.role === "VLAN_TRUNK")!;
    trunk.vlanIds = [30, 31];

    const files = generateNetworkdFiles(config, DEFAULT_ZONE_CONFIG);

    const netdev30 = files.find((f) => f.filename === "20-vlan30.netdev");
    expect(netdev30!.content).toContain("Kind=vlan");
    expect(netdev30!.content).toContain("Id=30");

    const network30 = files.find((f) => f.filename === "20-vlan30.network");
    expect(network30!.content).toContain("Address=10.10.30.1/24");

    const netdev31 = files.find((f) => f.filename === "20-vlan31.netdev");
    expect(netdev31!.content).toContain("Id=31");

    const network31 = files.find((f) => f.filename === "20-vlan31.network");
    expect(network31!.content).toContain("Address=10.10.31.1/24");

    const trunkParentFile = files.find((f) => f.filename === "10-port3.network");
    expect(trunkParentFile!.content).toContain("VLAN=vlan30");
    expect(trunkParentFile!.content).toContain("VLAN=vlan31");
  });

  it("brings up a SPARE port with no address", () => {
    const files = generateNetworkdFiles(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    const spareFile = files.find((f) => f.filename === "10-port4.network");
    expect(spareFile).toBeDefined();
    expect(spareFile!.content).not.toContain("Address=");
  });

  it("does not set IPForward=yes on a SPARE port, since it is not a routed interface", () => {
    const files = generateNetworkdFiles(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
    const spareFile = files.find((f) => f.filename === "10-port4.network");
    expect(spareFile!.content).not.toContain("IPForward=yes");
  });
});
