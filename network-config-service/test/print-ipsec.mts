// Writes one hotel with an IPsec link into the folder given, for test/ipsec.sh.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { swanctl } from "../src/ipsec.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

const out = process.argv[2], key = "c".repeat(32);
const c: PortsConfig = firstBootPlan(["port1", "port2", "port3", "port4", "port5"], zones);
c.ports[0].staticWan = { address: "198.51.100.2/28", gateway: "198.51.100.1", dns: ["9.9.9.9"] };
c.tunnels = [{ id: 1, name: "Head office", remote: "203.0.113.9", key, networks: ["172.20.0.0/16"], access: ["port5"] }];
const problems = checkPlan(c);
if (problems.length) throw Error(problems.join("\n"));
mkdirSync(join(out, "network"), { recursive: true });
writeFileSync(join(out, "rules.nft"), generateNftablesRuleset(c, zones));
writeFileSync(join(out, "ipsec.conf"), swanctl(c, { [key]: "test-only-key-with-odd-\"}#-characters" })!);
for (const f of generateNetworkdFiles(c, zones)) if (f.filename.includes("ipsec")) writeFileSync(join(out, "network", f.filename), f.content);
