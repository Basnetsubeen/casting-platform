// Generate firewall fixtures for the disconnected kernel drill.
import { writeFileSync } from "node:fs";
import { nftRuleset } from "../../src/nft.js";
import { policySchema } from "../../src/policy.js";
const networks = [
  { id:"port5", role:"CORPORATE", subnet:"10.10.40.0/24" },
  { id:"vlan30", role:"IPTV", subnet:"10.10.30.0/24" },
];
const mac = "02:00:00:00:00:50";
const policy = policySchema.parse({ approve: networks.map(n => n.id) });
for (const [name, seconds] of [["permanent",null],["temporary",5],["revoked",0]] as const) {
  writeFileSync(process.argv[2] + "/" + name + ".nft", nftRuleset({policy, networks, queues:1, wans:[], isolated:[],
    admitted:seconds === 0 ? [] : [{mac,network:"vlan30",seconds}]}));
}
