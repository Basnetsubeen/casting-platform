// Prints a ruleset for the real-kernel checks: the factory one (with two TV VLANs) for test/dnat-forward.sh,
// or with "forwards" one with port forwards for test/port-forward.sh.
import { firstBootPlan } from "../src/gateway.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { defaultPortsConfig, DEFAULT_ZONE_CONFIG } from "../src/types.js";

const config = process.argv[2] === "forwards" ? firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], DEFAULT_ZONE_CONFIG) : defaultPortsConfig();
if (process.argv[2] === "forwards")
  config.forwards = [
    { name: "Open", protocol: "tcp", port: 8443, to: "10.10.40.10", toPort: 443 },
    { name: "Limited", protocol: "tcp", port: 8444, to: "10.10.40.10", toPort: 444, sources: ["198.51.100.9"] },
  ];
else config.ports.find((p) => p.role === "VLAN_TRUNK")!.vlanIds = [30, 31];
process.stdout.write(generateNftablesRuleset(config, DEFAULT_ZONE_CONFIG));
