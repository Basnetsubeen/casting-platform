// Writes one hotel with two IPsec links, BGP over the first and OSPF over the second, into the folder given, for test/vpn-routes.sh.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { swanctl } from "../src/ipsec.js";
import { checkPlan } from "../src/plan.js";
import { frr } from "../src/routing.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

const out = process.argv[2], [a, b, k] = ["a", "b", "c"].map((v) => v.repeat(32));
const c: PortsConfig = firstBootPlan(["port1", "port2", "port3", "port4", "port5"], zones);
c.ports[0].staticWan = { address: "198.51.100.2/28", gateway: "198.51.100.1", dns: ["9.9.9.9"] };
c.tunnels = [
  { id: 1, name: "Cloud", remote: "203.0.113.9", key: k, inside: "169.254.10.2/30", networks: [], access: ["port5"] },
  { id: 2, name: "Head office", remote: "203.0.113.10", key: k, inside: "169.254.10.6/30", networks: [], access: ["port5"] },
];
c.routing = { share: ["port5"], accept: ["172.20.0.0/15", "10.0.0.0/8"], ospf: { networks: ["ipsec2"], area: 0, key: a }, bgp: { as: 65010, peers: [{ name: "Cloud router", network: "ipsec1", address: "169.254.10.1", as: 64512, key: b }] } };
const problems = checkPlan(c), keys = { [a]: "Ospf.Key-1234567", [b]: "Bgp.Key-12345678", [k]: "test-only-shared-key" };
if (problems.length) throw Error(problems.join("\n"));
mkdirSync(join(out, "network"), { recursive: true });
writeFileSync(join(out, "rules.nft"), generateNftablesRuleset(c, zones));
writeFileSync(join(out, "ipsec.conf"), swanctl(c, keys)!);
writeFileSync(join(out, "frr.conf"), frr(c, keys)!);
for (const f of generateNetworkdFiles(c, zones)) if (f.filename.includes("ipsec")) writeFileSync(join(out, "network", f.filename), f.content);
