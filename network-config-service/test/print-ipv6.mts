// Writes one hotel with IPv6 into the folder given, for test/ipv6.sh: once with a block from the provider, once with a fixed one.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { guestEntries, guestNetworks, nftRuleset, tcAddDevice, tcSetupCommands, tcSixAdd, isBestEffort } from "../../portal-service/src/generators.js";
import { nftRuleset as securityRules } from "../../security-service/src/nft.js";
import { policySchema } from "../../security-service/src/policy.js";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { hostLists } from "../src/objects.js";
import { checkPlan } from "../src/plan.js";
import { peerFile } from "../src/pppoe.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

const out = process.argv[2], networks = [{ network: "port2", id: 1 }, { network: "vlan130", id: 7 }];
const hotel = (ipv6: PortsConfig["ipv6"]): PortsConfig => {
  const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5"], zones);
  c.ports[0].staticWan = { address: "198.51.100.2/28", gateway: "198.51.100.1", dns: ["9.9.9.9"] };
  c.ports[2].vlanIds = [130];
  c.ports[2].tags = [{ id: 130, name: "Office", service: "LAN", subnet: "10.30.0.0/24", internet: true, pool: { start: "10.30.0.10", end: "10.30.0.99", lease: 3600 } }];
  return {
    ...c, ipv6, addressLists: [{ name: "Bad", entries: ["203.0.113.66"], six: ["2001:db8:f::66"] }, { name: "Named", entries: [], hosts: ["bad.example.com"] }],
    rules: [
      { name: "Bad", from: "vlan130", to: "port1", protocol: "any", destinationList: "Bad", action: "drop" },
      { name: "Named", from: "vlan130", to: "port1", protocol: "any", destinationList: "Named", action: "drop" },
      { name: "Mail", from: "vlan130", to: "port1", protocol: "tcp", port: 25, action: "drop" },
    ],
  };
};
const plans = { asked: hotel({ wan: "port1", networks }), fixed: hotel({ wan: "port1", networks, static: { address: "2001:db8:ffff::2/64", gateway: "2001:db8:ffff::1", prefix: "2001:db8:40::/48" } }) };
const two = structuredClone(plans.asked), check = { port: 443, weight: 1 };
two.ports[0].uplink = { ...check, target: "198.51.100.1", tier: 1 };
two.ports[3] = { portId: "port4", interfaceName: "port4", role: "WAN", mode: "ACCESS", vlanIds: [], uplink: { ...check, target: "9.9.9.9", tier: 2 } };
const dialled = structuredClone(plans.asked);
delete dialled.ports[0].staticWan;
Object.assign(dialled.ports[0], { interfaceName: "pppoe1", pppoe: { user: "hotel", key: "a".repeat(32), dns: ["9.9.9.9"] } });
for (const [name, c] of Object.entries({ ...plans, dual: two, dialled })) {
  const problems = checkPlan(c);
  if (problems.length) throw Error(problems.join("\n"));
  mkdirSync(join(out, name), { recursive: true });
  for (const f of generateNetworkdFiles(c, zones)) writeFileSync(join(out, name, f.filename), f.content);
  writeFileSync(join(out, name + ".nft"), generateNftablesRuleset(c, zones));
}
writeFileSync(join(out, "peer"), peerFile(dialled.ports[0], "secret", true));
writeFileSync(join(out, "named"), hostLists(plans.asked)[0].set + "_six");
const net = guestNetworks(guestEntries(plans.asked.ports as never, undefined, [], ["port2"]))[0], phone = { mac: "02:00:00:00:00:21", ip: "10.10.20.21", downKbps: 8000, upKbps: 8000 };
const script = (cmds: string[][]) => cmds.map((c) => c.join(" ") + (isBestEffort(c) ? " 2>/dev/null || true" : "")).join("\n") + "\n";
writeFileSync(join(out, "portal-closed.nft"), nftRuleset([net], []));
writeFileSync(join(out, "portal-open.nft"), nftRuleset([net], [phone], [], new Set(["port2 " + phone.mac])));
writeFileSync(join(out, "shape.sh"), script([...tcSetupCommands(net), ...tcAddDevice(net, phone), ...tcSixAdd(net, phone.mac, 21)]));
// The security service's rules for the same hotel, without and with SSL inspection for the office.
const guests = { id: "port2", role: "HOTSPOT", subnet: "10.10.20.0/24", six: ["2001:db8:40:1::/64"] }, office = { id: "vlan130", role: "LAN", subnet: "10.30.0.0/24", six: ["2001:db8:40:7::/64"] };
const secured = (opened: boolean) => securityRules({ networks: [guests, opened ? { ...office, inner: "127.65.0.0/16" } : office], wans: ["port1"], queues: 1, isolated: [{ mac: phone.mac, seconds: null }],
  blocked: ["203.0.113.0/24", "2001:db8:e::/48"], listed: { block: ["2001:db8:f::88"], watch: [] }, policy: policySchema.parse({ threats: "block", tls: { networks: opened ? ["vlan130"] : [] }, flood: { mode: "block", device: 50 } }) });
writeFileSync(join(out, "security.nft"), secured(false));
writeFileSync(join(out, "opened.nft"), secured(true));
