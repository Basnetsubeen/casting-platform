// Writes one plan with a PPPoE line on a provider VLAN, an automatic (DHCP) line and a phone on USB, for test/auto-lines.sh.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { checkPlan } from "../src/plan.js";
import { peerFile } from "../src/pppoe.js";
import { DEFAULT_ZONE_CONFIG as zones, USB_PORT } from "../src/types.js";

const out = process.argv[2], uplink = { target: "192.0.2.80", port: 443, weight: 1, tier: 1 };
const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
Object.assign(c.ports[0], { interfaceName: "pppoe1", pppoe: { user: "hotel@isp.example", key: "a".repeat(32), dns: ["9.9.9.9"], vlan: 35 }, uplink });
c.ports[3] = { portId: "port4", interfaceName: "port4", role: "WAN", mode: "ACCESS", vlanIds: [], uplink: { ...uplink, tier: 2 } };
c.ports.push({ portId: USB_PORT, interfaceName: USB_PORT, role: "WAN", mode: "ACCESS", vlanIds: [], uplink: { ...uplink, tier: 3 } });
c.ipv6 = { wan: "port1", networks: [{ network: "port2", id: 1 }] };
const problems = checkPlan(c);
if (problems.length) throw Error(problems.join("\n"));
mkdirSync(join(out, "network"), { recursive: true });
writeFileSync(join(out, "rules.nft"), generateNftablesRuleset(c, zones));
for (const f of generateNetworkdFiles(c, zones)) writeFileSync(join(out, "network", f.filename), f.content);
writeFileSync(join(out, "peer"), peerFile(c.ports[0], 'pa"ss\\word 1', true));
writeFileSync(join(out, "plan.json"), JSON.stringify(c));
