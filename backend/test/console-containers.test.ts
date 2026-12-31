import { expect, it } from "vitest";
import { isOn, statusOf, steps, type Workload } from "../../cms/app/lib/containers.js";
import { addNetwork, freePorts, networksOf, placeOf, portNumber, removeNetwork, type Plan } from "../../cms/app/lib/gateway.js";
import { checkPlan } from "../../network-config-service/src/plan.js";
import { gatewayVlans } from "../src/path-care.js";

const plan = (): Plan => ({
  version: 2, routes: [], rules: [],
  ports: [
    { portId: "port1", interfaceName: "port1", role: "WAN", mode: "ACCESS", vlanIds: [] },
    { portId: "port2", interfaceName: "port2", role: "HOTSPOT", mode: "ACCESS", vlanIds: [], subnet: "10.10.20.0/24", internet: true },
    { portId: "port5", interfaceName: "port5", role: "CORPORATE", mode: "ACCESS", vlanIds: [], subnet: "10.10.40.0/24", internet: true },
  ],
});
const row = (o: Partial<Workload> = {}): Workload => ({ name: "till-link", image: "sha256:" + "a".repeat(64), state: "approved", health: "none", network: "console", memory: 64, cpu: 0.5, persistent: true, vlan: null, address: null, problem: "choose", ...o });
const said = (...a: Parameters<typeof steps>) => steps(...a).map((s) => [s.method, s.path, ...(s.body ? [s.body] : [])]);

it("adds a network for containers without a port, a VLAN number or DHCP to think about", () => {
  const d = plan();
  expect(addNetwork(d, { kind: "APPS", name: "Property system link", on: "", subnet: "10.60.0.0/28" })).toBe("vlan4000");
  expect(addNetwork(d, { kind: "APPS", name: "Door locks", on: "", subnet: "10.61.0.0/28" })).toBe("vlan4001");
  expect(checkPlan(d as never)).toEqual([]);
  expect(networksOf(d).slice(-2).map((n) => [n.name, n.role, n.internet, placeOf(n)])).toEqual([["Property system link", "LAN", true, "Inside this device"], ["Door locks", "LAN", true, "Inside this device"]]);
  expect(placeOf(networksOf(d)[0])).toBe("Port 2");
  expect(freePorts(d)).toEqual([]);
  // Nothing on a switch or an access point can use it.
  expect(gatewayVlans(d.ports as never)).toEqual([]);
  expect(portNumber("port8")).toBe("Containers");
  removeNetwork(d, "vlan4000"); expect(d.ports).toHaveLength(4);
  removeNetwork(d, "vlan4001"); expect(d.ports.map((p) => p.portId)).toEqual(["port1", "port2", "port5"]);
});
it("says how a container is in plain words", () => {
  expect(statusOf(row())[1]).toBe("Choose a network");
  expect(statusOf(row({ state: "running", problem: null }))).toEqual(["status-online", "Running"]);
  expect(statusOf(row({ state: "running", problem: "gone" }))).toEqual(["status-offline", "Its network was removed"]);
  expect(statusOf(row({ state: "running", problem: "changed" }))).toEqual(["status-degraded", "Its network has other addresses now"]);
  expect(statusOf(row({ state: "running", problem: null, health: "unhealthy" }))[0]).toBe("status-degraded");
  expect(statusOf(row({ state: "restarting", problem: null }))[1]).toBe("Keeps restarting");
  expect(statusOf(row({ state: "exited", problem: null }))).toEqual(["", "Off"]);
  expect(statusOf(row({ state: "blocked", problem: null }))[0]).toBe("status-offline");
  expect([isOn(row()), isOn(row({ state: "running" }))]).toEqual([false, true]);
});
it("turns the form into the fewest changes, in the order that interrupts least", () => {
  const to = { vlan: 4000, address: null };
  expect(said(row(), { on: true, vlan: 4000, address: "" })).toEqual([["PUT", "/till-link/network", to], ["POST", "/till-link/deploy"]]);
  expect(said(row(), { on: false, vlan: 4000, address: " 10.60.0.5 " })).toEqual([["PUT", "/till-link/network", { vlan: 4000, address: "10.60.0.5" }]]);
  const on = row({ state: "running", vlan: 4000, address: "10.60.0.2", problem: null });
  expect(said(on, { on: true, vlan: 4000, address: "10.60.0.2" })).toEqual([]);
  expect(said(on, { on: true, vlan: 4001, address: "" })).toEqual([["PUT", "/till-link/network", { vlan: 4001, address: null }]]);
  expect(said(on, { on: false, vlan: 4001, address: "" })).toEqual([["POST", "/till-link/stop"], ["PUT", "/till-link/network", { vlan: 4001, address: null }]]);
  // The same network again, after its addresses changed. The old address no longer counts.
  expect(said({ ...on, problem: "changed" }, { on: true, vlan: 4000, address: "10.60.0.2" })).toEqual([["PUT", "/till-link/network", to]]);
  expect(said(row({ state: "exited", vlan: 4000, address: "10.60.0.2", problem: null }), { on: true, vlan: 4000, address: "10.60.0.2" })).toEqual([["POST", "/till-link/start"]]);
  // A container whose network is written in its profile.
  expect(said(row({ network: "none", problem: null }), { on: true, address: "" })).toEqual([["POST", "/till-link/deploy"]]);
});
