// Writes the hotel's real firewall, sign-in rules, address service and speed limits for run.sh. Usage: tsx print.mts <dir>
import { mkdirSync, writeFileSync } from "node:fs";
import { firstBootPlan } from "../../../network-config-service/src/gateway.js";
import { generateNftablesRuleset } from "../../../network-config-service/src/generators/nftables.js";
import { checkPlan } from "../../../network-config-service/src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones } from "../../../network-config-service/src/types.js";
import { dnsmasqConf, guestEntries, guestNetworks, isBestEffort, nftRuleset, sitesRuleset, tcSetupCommands } from "../../../portal-service/src/generators.js";

const dir = process.argv[2], c = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
mkdirSync(dir, { recursive: true });
// Small enough that a few leases fill it.
c.ports[1].pool = { start: "10.10.20.50", end: "10.10.20.69", lease: 3600 };
c.ports[2].vlanIds = [30, 50];
c.ports[2].tags = [{ id: 30, subnet: "10.10.30.0/24" }, { id: 50, service: "GUEST", subnet: "10.10.50.0/24", signIn: false, internet: true, pool: { start: "10.10.50.50", end: "10.10.50.90", lease: 3600 } }];
c.guestDns = { servers: ["1.1.1.1"], names: [] };
const problems = checkPlan(c);
if (problems.length) throw Error(problems.join("\n"));
const nets = guestNetworks(guestEntries(c.ports as never, c.guestDns));
writeFileSync(dir + "/ports.json", JSON.stringify(c));
writeFileSync(dir + "/firewall.nft", generateNftablesRuleset(c, zones));
writeFileSync(dir + "/portal.nft", sitesRuleset(nets) + nftRuleset(nets, []));
writeFileSync(dir + "/dnsmasq.conf", dnsmasqConf(nets, "/var/lib/portal-service"));
writeFileSync(dir + "/shape.sh", nets.flatMap(tcSetupCommands).map((x) => x.join(" ") + (isBestEffort(x) ? " 2>/dev/null || true" : "")).join("\n"));
