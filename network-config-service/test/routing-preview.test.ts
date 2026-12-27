import { it, expect } from "vitest";
import { firstBootPlan } from "../src/gateway.js";
import { DEFAULT_ZONE_CONFIG } from "../src/types.js";
import { routingPreview } from "../src/routing-preview.js";

const plan = firstBootPlan(["port1","port2","port3","port4","port5","port6"], DEFAULT_ZONE_CONFIG);
const trunk = plan.ports.find(p=>p.role==="VLAN_TRUNK")!;
trunk.tags!.push({id:120,service:"LAN",subnet:"10.20.0.0/24"},{id:121,service:"LAN",subnet:"10.21.0.0/24"});
const link = "vlan120";
const bgp = {protocol:"bgp",link,peer:"10.20.0.2",local:64512,remote:64513,imports:["172.20.0.0/16"],exports:["vlan121"]};

it("previews explicitly filtered eBGP without redistributing connected networks",()=>{
  const result = routingPreview(plan,bgp).candidate;
  expect(result).toContain("ip prefix-list AURORA-IN permit 172.20.0.0/16");
  expect(result).toContain("network 10.21.0.0/24");
  expect(result).toContain("neighbor 10.20.0.2 maximum-prefix 1");
  expect(result).not.toContain("redistribute connected");
  for(const patch of [{peer:"10.20.0.1"},{peer:"10.21.0.2"},{imports:["0.0.0.0/0"]},{imports:["10.0.0.0/8"]},{exports:["port2"]},{link:"port2"},{local:"64512\nexit"}])
    expect(routingPreview(plan,{...bgp,...patch}).error).toBeTruthy();
});

it("limits each routing candidate to the chosen private link",()=>{
  expect(routingPreview(plan,{link,protocol:"ospf",area:"0.0.0.0"}).candidate).toContain("network 10.20.0.0/24 area 0.0.0.0");
  expect(routingPreview(plan,{link,protocol:"rip"}).candidate).toContain("version 2");
  expect(routingPreview(plan,{link,protocol:"eigrp",local:99}).candidate).toContain("router eigrp 99");
  expect(routingPreview(plan,{link:"port2",protocol:"rip"}).error).toBeTruthy();
});
