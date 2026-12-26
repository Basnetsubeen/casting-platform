// Writes the gateway's and the sign-in service's rules for one hotel that uses every per-network switch, for test/switches.sh.
import { mkdirSync, writeFileSync } from "node:fs";
import { firstBootPlan } from "../src/gateway.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones } from "../src/types.js";
import { dnsmasqConf, guestEntries, guestNetworks, nftRuleset, tcSetupCommands } from "../../portal-service/src/generators.js";

const out = process.argv[2];
const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], zones);
c.ports[2].vlanIds = [30, 120, 130, 140, 150];
c.ports[2].tags = [
  ...c.ports[2].tags!,
  { id: 120, name: "Lobby", service: "GUEST", subnet: "10.20.0.0/24", internet: true, signIn: false, qos: { downKbps: 20000, upKbps: 5000, priorityKbps: 1000 } },
  { id: 130, name: "Servers", service: "LAN", subnet: "10.30.0.0/24", internet: true, nat: false },
  { id: 140, name: "Old office", service: "LAN", subnet: "10.40.0.0/24", internet: true, off: true },
  { id: 150, name: "Conference", service: "GUEST", subnet: "10.50.0.0/24", internet: true, dhcp: false },
];
c.rules = [{ from: "port5", to: "vlan140", protocol: "any", action: "accept" }];
const problems = checkPlan(c);
if (problems.length) throw Error(problems.join("\n"));
const nets = guestNetworks(guestEntries(c.ports as never));
mkdirSync(out, { recursive: true });
writeFileSync(out + "/rules.nft", generateNftablesRuleset(c, zones));
writeFileSync(out + "/portal.nft", nftRuleset(nets, [], ["02:00:00:00:00:66"]));
writeFileSync(out + "/dnsmasq.conf", dnsmasqConf(nets, "/tmp"));
writeFileSync(out + "/shape.sh", tcSetupCommands(nets.find((n) => n.guestIf === "vlan120")!).map((v) => v.join(" ") + (v.includes("del") ? " 2>/dev/null || true" : "")).join("\n") + "\n");
