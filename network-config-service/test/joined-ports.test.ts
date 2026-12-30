import { describe, expect, it } from "vitest";
import { describeChanges } from "../src/describe.js";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { readBond, rebuild, staleLinks } from "../src/bonds.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

const plain = () => {
  const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
  c.ports[3] = { portId: "port4", interfaceName: "port4", role: "SPARE", mode: "ACCESS", vlanIds: [] };
  return c;
};
const joined = (change: Partial<NonNullable<PortsConfig["ports"][number]["bond"]>> = {}) => {
  const c = plain();
  c.ports[2].bond = { with: ["port4"], mode: "LACP", ...change };
  return c;
};
const file = (c: PortsConfig, name: string) => generateNetworkdFiles(c, zones).find((f) => f.filename === name)?.content;

describe("joined ports", () => {
  it("makes one link of two ports and moves the VLANs onto it", () => {
    const c = joined();
    expect(checkPlan(c)).toEqual([]);
    expect(file(c, "15-lag3.netdev")).toBe("[NetDev]\nName=lag3\nKind=bond\n\n[Bond]\nMode=802.3ad\nLACPTransmitRate=fast\nTransmitHashPolicy=layer3+4\nMIIMonitorSec=100ms\n");
    expect(file(c, "15-lag3.network")).toContain("VLAN=vlan" + c.ports[2].vlanIds[0]);
    for (const port of ["port3", "port4"]) {
      expect(file(c, `10-${port}.network`)).toContain("Bond=lag3");
      expect(file(c, `10-${port}.network`)).toContain("LLDP=yes");
      expect(file(c, `10-${port}.network`)).not.toContain("VLAN=");
    }
  });
  it("can keep the second port as a spare for a switch without LACP", () => {
    expect(file(joined({ mode: "BACKUP" }), "15-lag3.netdev")).toContain("Mode=active-backup\nMIIMonitorSec=100ms");
  });
  it("leaves a single trunk as it was", () => {
    expect(file(plain(), "10-port3.network")).toContain("VLAN=vlan");
    expect(generateNetworkdFiles(plain(), zones).some((f) => f.filename.includes("lag"))).toBe(false);
  });
  it.each([
    ["a port that is in use", (c: PortsConfig) => { c.ports[2].bond!.with = ["port2"]; }, /unused/],
    ["a port joined to itself", (c: PortsConfig) => { c.ports[2].bond!.with = ["port3"]; }, /unused/],
    ["a port that is not there", (c: PortsConfig) => { c.ports = c.ports.filter((p) => p.portId !== "port4"); }, /unused/],
    ["the same port twice", (c: PortsConfig) => { c.ports[2].bond!.with = ["port4", "port4"]; }, /Duplicate/],
    ["a port that is not shared", (c: PortsConfig) => { c.ports[1].bond = { with: ["port4"], mode: "LACP" }; delete c.ports[2].bond; }, /Shared/],
  ])("refuses %s", (_, change, message) => {
    const c = joined(); change(c);
    expect(checkPlan(c).join()).toMatch(message);
  });
  it("says what changes in plain words", () => {
    expect(describeChanges(plain(), joined())).toContain("Join ports 3 and 4 as one link (LACP)");
    expect(describeChanges(joined(), joined({ mode: "BACKUP" }))).toContain("Join ports 3 and 4 as one link (one at a time)");
    expect(describeChanges(joined(), plain())).toContain("Port 3 is no longer joined with another port");
  });
  it("removes only the links that move or change", () => {
    const vlans = plain().ports[2].vlanIds.map((id) => "vlan" + id);
    expect(staleLinks(plain(), plain())).toEqual([]);
    expect(staleLinks(plain(), joined())).toEqual(vlans);
    expect(staleLinks(joined(), joined())).toEqual([]);
    expect(staleLinks(joined(), joined({ mode: "BACKUP" }))).toEqual([...vlans, "lag3"]);
    expect(staleLinks(joined(), plain())).toEqual([...vlans, "lag3"]);
  });
  it("starts only the ports a moved VLAN sits on again, and never an internet line", () => {
    const moved = plain(); moved.ports[3] = { ...moved.ports[2], portId: "port4", interfaceName: "port4" }; moved.ports[2] = { ...plain().ports[3], portId: "port3", interfaceName: "port3" };
    expect(rebuild(plain(), moved)).toEqual(["port4"]);
    const line = plain(); line.ports[0].uplink = { ...line.ports[0].uplink!, tier: 2 };
    expect(rebuild(plain(), line)).toEqual([]);
    expect(rebuild(plain(), plain())).toEqual([]);
  });
});

const lacp = (second: string) => `Ethernet Channel Bonding Driver: v6.1.0

Bonding Mode: IEEE 802.3ad Dynamic link aggregation
MII Status: up

802.3ad info
LACP active: on
Active Aggregator Info:
	Aggregator ID: 1
	Number of ports: 2
	Partner Mac Address: 02:00:00:00:00:99

Slave Interface: port3
MII Status: up
Speed: 1000 Mbps
Link Failure Count: 0
Aggregator ID: 1

Slave Interface: port4
${second}
`;
describe("reading a joined link", () => {
  it("counts a port only when the switch has joined it too", () => {
    expect(readBond(lacp("MII Status: up\nLink Failure Count: 2\nAggregator ID: 1"))).toEqual([{ portId: "port3", state: "working" }, { portId: "port4", state: "working" }]);
    expect(readBond(lacp("MII Status: up\nLink Failure Count: 0\nAggregator ID: 2"))[1]).toEqual({ portId: "port4", state: "not-joined" });
    expect(readBond(lacp("MII Status: down\nLink Failure Count: 1\nAggregator ID: 1"))[1]).toEqual({ portId: "port4", state: "no-link" });
  });
  it("reports a switch that does not answer LACP", () => {
    expect(readBond(lacp("MII Status: up\nAggregator ID: 2").replace("02:00:00:00:00:99", "00:00:00:00:00:00")).map((p) => p.state)).toEqual(["not-joined", "not-joined"]);
  });
  it("shows the waiting port of a pair used one at a time", () => {
    const text = "Bonding Mode: fault-tolerance (active-backup)\nCurrently Active Slave: port3\nMII Status: up\n\nSlave Interface: port3\nMII Status: up\n\nSlave Interface: port4\nMII Status: up\n";
    expect(readBond(text)).toEqual([{ portId: "port3", state: "working" }, { portId: "port4", state: "waiting" }]);
  });
  it("knows nothing from an empty file", () => expect(readBond("")).toEqual([]));
});
