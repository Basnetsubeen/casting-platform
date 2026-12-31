// Writes one trunk alone, then with its networks on more sockets, and what to delete between them, for test/network-sockets.sh.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { staleLinks } from "../src/bonds.js";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

/** Cameras on VLAN 100 (gateway at the end, two known devices, 20 Mbps), TVs on VLAN 30. Ports 4 and 6 are unused. */
const plan = (sockets: string[], native?: number, more: (c: PortsConfig) => void = () => {}): PortsConfig => {
  const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
  for (const i of [3, 5]) c.ports[i] = { portId: "port" + (i + 1), interfaceName: "port" + (i + 1), role: "SPARE", mode: "ACCESS", vlanIds: [] };
  c.ports[0].staticWan = { address: "198.51.100.2/24", gateway: "198.51.100.1", dns: ["198.51.100.1"] };
  c.ports[2].vlanIds = [30, 100];
  c.ports[2].tags = [{ id: 30, subnet: "10.10.30.0/24" }, { id: 100, subnet: "10.10.100.0/24", service: "LAN", internet: true, gateway: "10.10.100.254", ...(sockets.length ? { ports: sockets } : {}),
    pool: { start: "10.10.100.50", end: "10.10.100.99", lease: 600, reserved: [{ name: "One", mac: "02:00:00:00:00:04", address: "10.10.100.20" }, { name: "Two", mac: "02:00:00:00:00:06", address: "10.10.100.21" }, { name: "Trunk", mac: "02:00:00:00:00:03", address: "10.10.100.22" }] } }];
  if (native) c.ports[2].native = native;
  more(c);
  return c;
};
const steps: [string, PortsConfig][] = [["alone", plan([])], ["sockets", plan(["port4", "port6"], 100)], ["fewer", plan(["port4"])], ["known", plan(["port4", "port6"], undefined, (c) => { Object.assign(c.ports[2].tags![1], { known: true, limit: { downKbps: 20000, upKbps: 20000 } }); })], ["more", plan(["port4"], undefined, (c) => { c.ports[2].tags![1].also = ["10.10.100.7"]; c.routes = [{ destination: "203.0.113.0/24", block: true, metric: 10 }]; })], ["again", plan([])]];
steps.forEach(([name, c], i) => {
  const wrong = checkPlan(c); if (wrong.length) throw Error(name + ": " + wrong.join("; "));
  const dir = join(process.argv[2], name);
  mkdirSync(dir, { recursive: true });
  for (const f of generateNetworkdFiles(c, zones)) if (/port[1346]\.|sw3|vlan|10-lo/.test(f.filename)) writeFileSync(join(dir, f.filename), f.content);
  writeFileSync(join(dir, "rules"), generateNftablesRuleset(c, zones));
  writeFileSync(join(dir, "delete"), i ? staleLinks(steps[i - 1][1], c).map((l) => l + "\n").join("") : "");
});
