// Prints the default ruleset (with two TV VLANs) for test/dnat-forward.sh.
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { defaultPortsConfig, DEFAULT_ZONE_CONFIG } from "../src/types.js";

const config = defaultPortsConfig();
config.ports.find((p) => p.role === "VLAN_TRUNK")!.vlanIds = [30, 31];
process.stdout.write(generateNftablesRuleset(config, DEFAULT_ZONE_CONFIG));
