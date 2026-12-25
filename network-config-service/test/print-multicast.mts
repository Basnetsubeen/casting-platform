// Prints the firewall for os-image/tests/multicast.sh: channels from VLAN 40 or VLAN 20 may reach the TV networks.
import { firstBootPlan } from "../src/gateway.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones } from "../src/types.js";

const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
c.ports[2].vlanIds = [20, 30, 40, 50];
c.ports[2].tags = [{ id: 20, subnet: "10.20.20.0/24" }, { id: 30, subnet: "10.20.30.0/24" }, { id: 40, service: "LAN", subnet: "10.20.40.0/24" }, { id: 50, service: "GUEST", subnet: "10.20.50.0/24" }];
c.multicast = { networks: ["vlan20", "vlan30"], from: process.argv[2], channels: ["239.1.1.0/24"] };
const problems = checkPlan(c);
if (problems.length) throw Error(problems.join("\n"));
process.stdout.write(generateNftablesRuleset(c, zones));
