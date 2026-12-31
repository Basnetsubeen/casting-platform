import { expect, it } from "vitest";
import { gateway, gatewayStatus } from "../src/alerts/gateway.js";

const now = 1_800_000_000_000;
const status = (change: object = {}) => gatewayStatus(gateway.parse({
  sampledAt: now, simulation: false, pending: null, ports: [{ portId: "port1", state: "up" }],
  config: { ports: [{ portId: "port1", role: "WAN" }] }, ...change,
}), now);
const joined = (state: string) => [{ portId: "port3", mode: "LACP", ports: [{ portId: "port3", state: "working" }, { portId: "port4", state }] }];

it("warns before a full firewall table, distinguishes missing samples and preserves an outage", () => {
  const capacity = { used:80, limit:100 };
  expect(status({ capacity }).detail).toContain("80%");
  expect(status({ capacity:{ used:95, limit:100 } }).detail).toContain("New sessions may fail");
  expect(status({ capacity:{ used:79, limit:100 } }).state).toBe("up");
  expect(status({ capacity:null }).detail).toContain("counters unavailable");
  expect(status({ capacity:{ used:0, limit:0 } }).state).toBe("warning");
  expect(status({ capacity, ports:[] }).state).toBe("down");
  expect(status({ capacity, simulation:true }).state).toBe("up");
});

it("warns when a joined link loses a cable or the switch side is missing", () => {
  expect(status({ joined: joined("working"), multicast: "running" }).state).toBe("up");
  expect(status({ joined: joined("waiting") }).state).toBe("up");
  expect(status({ joined: joined("no-link") })).toMatchObject({ state: "warning", detail: "Joined link reduced. No cable on port 4." });
  expect(status({ joined: joined("not-joined") }).detail).toContain("has not joined port 4");
  expect(status({ joined: [{ portId: "port3", mode: "LACP", ports: null }] }).state).toBe("warning");
});
it("warns when TV multicast has stopped, and stays quiet while a change is tried", () => {
  expect(status({ multicast: "stopped" }).detail).toContain("TV multicast has stopped");
  expect(status({ multicast: "stopped", pending: { deadline: now + 1000 } }).state).toBe("up");
});
it("warns when the spare can't take over", () => {
  expect(status({ pair: { role: "active", problem: null } }).state).toBe("up");
  expect(status({ pair: { role: "active", problem: "The spare can't be heard." } })).toMatchObject({ state: "warning", detail: "Spare device: The spare can't be heard." });
});
it("never hides a lost internet line", () => {
  expect(status({ joined: joined("no-link"), ports: [{ portId: "port1", state: "down" }] }).state).toBe("down");
});
it("says the hotel is still online when every line is over its limits", () => {
  const line = (change: object) => status({ config: { ports: [{ portId: "port1", role: "WAN", uplink: { target: "198.51.100.1" } }] }, uplinks: { links: [{ id: "port1", healthy: false, active: true, checked: now - 1000, ...change }] } });
  expect(line({})).toMatchObject({ state: "warning", detail: expect.stringContaining("still online") });
  expect(line({ active: false }).state).toBe("down");
});

it("warns about route churn without exposing prefixes and prioritises WAN loss", () => {
  const routingWatch = { online: true, total: 1, alerts: [{ prefix: "172.20.0.0/24" }] };
  expect(status({ routingWatch })).toMatchObject({ state: "warning", detail: expect.stringContaining("instability") });
  expect(status({ routingWatch }).detail).not.toContain("172.20");
  expect(status({ routingWatch, ports: [{ portId: "port1", state: "down" }] }).state).toBe("down");
  expect(status({ routingWatch, pending: { deadline: now + 1000 } }).state).toBe("up");
  expect(status({ routingWatch: { online: false, total: 0 } }).detail).toContain("monitoring unavailable");
  expect(status({ routingWatch: { online: true, total: 0 } }).state).toBe("up");
});
it("reports failed or unreadable BFD and incomplete routing", () => {
  for (const bfd of ["down", "unknown"]) {
    expect(status({ routingPeers: [{ bfd }] })).toMatchObject({ state: "warning", detail: expect.stringContaining("BFD") });
  }
  expect(status({routingPeers:[{bfd:"up",bfdMismatch:true}]}).detail).toContain("timer mismatch");
  expect(status({ routing: "waiting" }).detail).toContain("routing incomplete");
  expect(status({ routing: "learned", routingPeers: [{ bfd: "up" }] }).state).toBe("up");
});

it("keeps a recovering WAN visible until it can serve new traffic",()=>{
  const ports=["port1","port4"].map(portId=>({portId,role:"WAN",state:"up",uplink:{}}));
  const links=ports.map(({portId},i)=>({id:portId,healthy:true,active:i===1,checked:now,stabilizing:i===0?12:undefined}));
  expect(status({ports,config:{ports},uplinks:{links}})).toMatchObject({state:"warning",detail:expect.stringContaining("port1")});
});
