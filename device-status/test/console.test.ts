import { expect, test } from "vitest";
import { addresses, overview, plain } from "../src/console.js";
import { LIGHTS } from "../src/lights.js";

test("the console prints the state, what to do and each port in plain characters", () => {
  const out = overview({
    light: { state: "fault", ...LIGHTS.fault, fitted: false }, legend: [], pinSet: false, checkedAt: 0, uptimeSeconds: 7300, release: "1.2.3", memoryFree: 50, diskFree: 50,
    problems: [{ id: "port:port3", level: "fault", what: "Port 3: No cable, or the other end is off", fix: "Check the cable.", port: "port3" }],
    ports: [{ id: "port3", role: "VLAN_TRUNK", light: "lost", text: "No cable, or the other end is off", speed: 0, devices: 0, mbpsIn: null, mbpsOut: null, neighbour: null, module: null },
      { id: "port2", role: "HOTSPOT", light: "ok", text: "Connected at 1 Gbps", speed: 1000, devices: 12, mbpsIn: 1, mbpsOut: 1, neighbour: { device: "sw-1", port: "Gi1/0/2", description: "" }, module: null }],
    internet: { state: "ok", latencyMs: 9, checkedAt: 1 }, heat: [{ name: "Processor", celsius: 51, limit: 100 }],
  });
  expect(out).toContain("GUESTS AFFECTED");
  expect(out).toContain("[DOWN] Port 3  Shared (VLANs)");
  expect(out).toContain("[ OK ] Port 2  Guest Wi-Fi    Connected at 1 Gbps, 12 devices -> sw-1 socket Gi1/0/2");
  expect(out).toMatch(/^[\x20-\x7e\n]*$/);
  expect(plain("Don’t \x1b[2J")).toBe("Don't [2J");
});

test("lists the addresses of the ports and nothing else", () => {
  expect(addresses('[{"ifname":"lo","addr_info":[{"local":"127.0.0.1"}]},{"ifname":"port1","addr_info":[{"local":"192.0.2.7"}]},{"ifname":"vlan30","addr_info":[{"local":"10.10.30.1"}]},{"ifname":"docker0","addr_info":[{"local":"172.17.0.1"}]}]'))
    .toEqual(["Port 1: 192.0.2.7", "TV network 30: 10.10.30.1"]);
  expect(addresses("")).toEqual([]);
});
