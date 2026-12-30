// Writes one trunk alone, joined with LACP and joined one at a time, and the links to delete between them, for test/joined-ports.sh.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rebuild, staleLinks } from "../src/bonds.js";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

const plan = (mode?: "LACP" | "BACKUP"): PortsConfig => {
  const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
  c.ports[2].vlanIds = [120]; c.ports[2].tags = [{ id: 120, subnet: "10.20.120.0/24" }];
  if (mode) c.ports[2].bond = { with: ["port4"], mode };
  return c;
};
const moved = () => {
  const c = plan();
  [c.ports[2], c.ports[3]] = [{ ...c.ports[3], portId: "port3", interfaceName: "port3" }, { ...c.ports[2], portId: "port4", interfaceName: "port4" }];
  return c;
};
const steps: [string, PortsConfig][] = [["alone", plan()], ["lacp", plan("LACP")], ["backup", plan("BACKUP")], ["again", plan()], ["moved", moved()]];
steps.forEach(([name, c], i) => {
  const dir = join(process.argv[2], name);
  mkdirSync(dir, { recursive: true });
  for (const f of generateNetworkdFiles(c, zones)) if (/port[34]|lag|vlan/.test(f.filename)) writeFileSync(join(dir, f.filename), f.content);
  writeFileSync(join(dir, "rebuild"), i ? rebuild(steps[i - 1][1], c).join("\n") : "");
  writeFileSync(join(dir, "delete"), i ? staleLinks(steps[i - 1][1], c).map((l) => l + "\n").join("") : "");
});
