// Run with Node's TypeScript stripping after building network-config-service.
import { serviceDraft } from "../../cms/app/lib/workload-plan.ts";
import { upgrade, checkPlan } from "../../network-config-service/dist/plan.js";
import { defaultPortsConfig, DEFAULT_ZONE_CONFIG as settings } from "../../network-config-service/dist/types.js";
import { generateNftablesRuleset } from "../../network-config-service/dist/generators/nftables.js";
import assert from "node:assert/strict";

const base=upgrade(defaultPortsConfig(),settings);
const zone={vlan:405,address:"172.30.45.12/24",network:"hotel-net-lab620",trunk:"port3",device:"svc0.405"};
const plans={};
for (const [service,target] of Object.entries({radius:1812,snmp:1161,pms:5001})) {
  const outbound=service==="pms";
  const action=outbound?"outbound":"accept",protocol=outbound?"tcp":"udp";
  const rules=[{action,via:"port5",source:"10.10.40.15/32",target,protocol,host:21001}];
  const plan=serviceDraft(base,"access-0",{zone,rules});
  plan.routes.push({destination:"10.44.0.0/16",gateway:"10.10.40.2",metric:10,portId:"port5"});
  assert.deepEqual(checkPlan(plan),[]);
  const rule=plan.rules[0];
  assert.equal(rule.from,outbound?"vlan405":"port5");
  assert.equal(rule.to,outbound?"port5":"vlan405");
  const firewall=generateNftablesRuleset(plan,settings);
  assert.ok(firewall.includes(protocol+" dport "+target));
  assert.ok(firewall.includes("172.30.45.12"));
  assert.ok(firewall.includes("10.10.40.15"));
  assert.equal(base.rules.length,0);
  plans[service]=plan;
}
process.stdout.write(JSON.stringify({zone,plans}));
