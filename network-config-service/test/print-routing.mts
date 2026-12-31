// Writes one hotel that swaps routes over OSPF and BGP into the folder given, for test/routing.sh. "stub" or "nssa" after it puts OSPF in such an area.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { firstBootPlan } from "../src/gateway.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { checkPlan } from "../src/plan.js";
import { frr } from "../src/routing.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

const out = process.argv[2], a = "a".repeat(32), b = "b".repeat(32);
const c: PortsConfig = firstBootPlan(["port1", "port2", "port3", "port4", "port5"], zones);
c.ports[0].staticWan = { address: "198.51.100.2/28", gateway: "198.51.100.1", dns: ["9.9.9.9"] };
c.routing = { share: ["port5"], accept: ["172.20.0.0/15", "10.0.0.0/8"], ospf: { networks: ["port5"], area: 0, key: a }, bgp: { as: 65010, peers: [{ name: "Provider's router", network: "port1", address: "198.51.100.1", as: 65001, key: b }] } };
const kind = process.argv[3] as "stub" | "nssa" | undefined;
if (kind) { c.routing.share.push("vlan30"); Object.assign(c.routing.ospf!, { area: 5, kind }); }
const problems = checkPlan(c);
if (problems.length) throw Error(problems.join("\n"));
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "rules.nft"), generateNftablesRuleset(c, zones));
writeFileSync(join(out, "frr.conf"), frr(c, { [a]: "Ospf.Key-1234567", [b]: "Bgp.Key-12345678" })!);
