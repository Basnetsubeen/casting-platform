// Writes a hotel with two networks for containers, for test/containers.sh.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { checkPlan } from "../src/plan.js";
import { APPS_PORT, DEFAULT_ZONE_CONFIG as zones } from "../src/types.js";

const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
c.ports[0].staticWan = { address: "198.51.100.2/28", gateway: "198.51.100.1", dns: ["9.9.9.9"] };
c.ports.push({ portId: APPS_PORT, interfaceName: APPS_PORT, role: "VLAN_TRUNK", mode: "TRUNK", vlanIds: [4000, 4001], tags: [
  { id: 4000, name: "Property system link", service: "LAN", subnet: "10.60.0.0/28", internet: true },
  { id: 4001, name: "Door locks", service: "LAN", subnet: "10.61.0.0/28", internet: false },
] });
c.rules = [{ name: "Tills to the link", from: "port5", to: "vlan4000", protocol: "tcp", port: 5010, action: "accept" }];
const wrong = checkPlan(c);
if (wrong.length) throw new Error(wrong.join("\n"));
const out = process.argv[2];
mkdirSync(join(out, "net"), { recursive: true });
for (const f of generateNetworkdFiles(c, zones)) writeFileSync(join(out, "net", f.filename), f.content);
writeFileSync(join(out, "rules.nft"), generateNftablesRuleset(c, zones));
writeFileSync(join(out, "ports.json"), JSON.stringify(c));
