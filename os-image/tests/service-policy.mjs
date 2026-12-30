import { serviceDraft } from "../../cms/app/lib/workload-plan.ts";
import { upgrade, checkPlan } from "../../network-config-service/dist/plan.js";
import { defaultPortsConfig, DEFAULT_ZONE_CONFIG as settings } from "../../network-config-service/dist/types.js";
import { generateNftablesRuleset } from "../../network-config-service/dist/generators/nftables.js";
import assert from "node:assert/strict";
const base=upgrade(defaultPortsConfig(),settings);
const spec={zone:{vlan:405,address:"172.30.45.12/24",network:"hotel-net-adapters",trunk:"port3",device:"svc0.405"},
 rules:[{action:"drop",via:"port5",source:"10.10.40.11/32",target:9080,protocol:"tcp",host:21000},
 {action:"accept",via:"port5",source:"10.10.40.0/24",target:9080,protocol:"tcp",host:21001},
 {action:"forward",via:"port1",source:"192.0.2.10/32",target:9080,protocol:"tcp",host:24055}]};
const plan=serviceDraft(base,"qa-pms",spec);
assert.deepEqual(checkPlan(plan),[]);
assert.equal(base.rules.length,0);
assert.throws(()=>serviceDraft(plan,"qa-pms",spec));
process.stdout.write(process.argv[2] === "--plan" ? JSON.stringify(plan) : generateNftablesRuleset(plan,settings));
