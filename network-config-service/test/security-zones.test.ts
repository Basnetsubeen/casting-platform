import {expect,it} from "vitest";
import {firstBootPlan} from "../src/gateway.js";
import {DEFAULT_ZONE_CONFIG as zones} from "../src/types.js";
import {checkPlan} from "../src/plan.js";
import {describeChanges} from "../src/describe.js";
import {generateNftablesRuleset} from "../src/generators/nftables.js";
import {zonePreview} from "../../cms/app/lib/zone-preview";
import {decide} from "../../cms/app/lib/gateway";
import type {Plan} from "../../cms/app/lib/gateway";

function fixture(){
 const c=firstBootPlan(["port1","port2","port3","port4","port5","port6"],zones);
 c.ports[0].staticWan={address:"198.51.100.2/28",gateway:"198.51.100.1",dns:["9.9.9.9"]};
 c.ports[3]={portId:"port4",interfaceName:"port4",role:"LAN",mode:"ACCESS",vlanIds:[],subnet:"10.10.60.0/24",internet:false};
 c.securityZones=[{name:"Media",members:["vlan30","port4"]}];
 return c;
}
const vip={name:"Receiver",address:"198.51.100.6",protocol:"tcp" as const,port:8443,to:"10.10.30.15",toPort:443,targetNetwork:"vlan30",sources:["192.0.2.0/24"]};
it("expands the controller preview into validated and ordered VLAN and physical port rules",()=>{
 const c=fixture(),plan=c as Plan;
 const preview=zonePreview(plan,"zone:Media","port5","tcp",443,"drop");
 expect(preview.error).toBe("");
 expect(preview.rules).toHaveLength(2);
 c.rules=preview.rules;
 expect(checkPlan(c)).toEqual([]);
 const nft=generateNftablesRuleset(c,zones);
 for (const id of ["port4","vlan30"])expect(nft).toMatch(new RegExp('iifname "' + id + '" oifname "port5" .*tcp dport 443 counter drop'));
 expect(zonePreview(plan,"zone:Media","port5","tcp",443,"accept").error).toContain("already decides");
 expect(zonePreview(plan,"port2","zone:Media","tcp",443,"accept").rules).toEqual([]);
 expect(zonePreview(plan,"port4","zone:Media","tcp",443,"accept").rules).toEqual([]);
 const wan=zonePreview(plan,"zone:Media","port1","udp",123,"accept");
 expect(wan.rules).toHaveLength(2);
 c.rules=wan.rules;
 expect(checkPlan(c)).toEqual([]);
 expect(generateNftablesRuleset(c,zones)).toContain("udp dport 123 counter accept");
});
it("rejects mixed guest zones, reused members, unknown VLANs and ambiguous names",()=>{
 for(const [name,members] of [["Other",["port2","port5"]],["Other",["port4"]],["Other",["vlan32"]],["media",["port5"]]] as const){
 const c=fixture();c.securityZones!.push({name,members:[...members]});expect(checkPlan(c).length).toBeGreaterThan(0);
 }
});
it("blocks before translation then restores source-limited access on the selected VLAN",()=>{
 const c=fixture();c.forwards=[{...vip,off:true}];
 expect(checkPlan(c)).toEqual([]);
 const rules=generateNftablesRuleset(c,zones);
 expect(rules).toContain('iifname "port1" ip daddr 198.51.100.6 tcp dport 8443 counter drop;');
 expect(rules).not.toContain("dnat to 10.10.30.15");
 expect(rules).not.toContain("ip daddr 10.10.30.15 tcp dport 443 ct status dnat accept;");
 const next={...c,forwards:[vip]};
 expect(checkPlan(next)).toEqual([]);
 expect(describeChanges(c,next).join()).toContain("allow");
 const open=generateNftablesRuleset(next,zones);
 expect(open).not.toContain("blocked_vips");
 expect(open).toMatch(/ip daddr 198\.51\.100\.6 .*192\.0\.2\.0\/24.*tcp dport 8443 dnat to 10\.10\.30\.15:443/);
 expect(open).toMatch(/oifname "vlan30".*192\.0\.2\.0\/24.*ct status dnat accept/);
});
it("rejects wrong VLAN and ambiguous external service bindings",()=>{
 const c=fixture();
 c.forwards=[{...vip,targetNetwork:"port5"}];expect(checkPlan(c).join()).toContain("outside the selected network");
 c.forwards=[{...vip,address:undefined},vip];expect(checkPlan(c).join()).toContain("line-wide");
 c.forwards.pop();c.mappings=[{name:"Camera",wan:"port1",address:vip.address,to:"10.10.40.10",tcp:["8440-8450"]}];
 expect(checkPlan(c).join()).toContain("one-to-one service");
});

it("enforces a Saturday overnight service exception and resumes the next policy at the UTC boundary",()=>{
 const c=fixture(),service={protocol:"tcp" as const,port:443};
 const fallback={from:"vlan30",to:"port5",...service,action:"drop" as const};
 c.rules=[{...fallback,action:"accept",window:{days:[6],start:1320,end:120}},fallback];
 expect(checkPlan(c)).toEqual([]);
 const allowed=(at:string)=>decide(c as Plan,"vlan30","port5",service,new Date(at+"Z")).allow;
 expect(["2026-12-12T21:59","2026-12-12T22:00","2026-12-13T01:59","2026-12-13T02:00","2026-12-13T22:00"].map(allowed)).toEqual([false,true,true,false,false]);
 const nft=generateNftablesRuleset(c,zones);
 expect(nft).toContain("meta day { 6 } meta hour >= 79200");
 expect(nft).toContain("meta day { 0 } meta hour < 7200");
 c.rules[0].window={days:[0,1],start:0,end:30};
 expect(allowed("2026-12-13T00:29")).toBe(true);
 expect(allowed("2026-12-13T00:30")).toBe(false);
 for (const invalid of [{days:[]},{days:[-1]},{days:[7]},{days:[1,1]},{start:30},{end:1440},{end:10.5}]){
   c.rules[0].window={days:[1],start:0,end:30,...invalid};
   expect(checkPlan(c).length).toBeGreaterThan(0);
 }
});
it("updates both VIP paths from a named list and rejects ambiguous or missing sources",()=>{
 const c=fixture();
 c.addressLists=[{name:"Support",entries:["192.0.2.40"]}];
 const {sources,...forward}=vip;
 c.forwards=[{...forward,sourceList:"Support"}];
 c.mappings=[{name:"Support2",wan:"port1",address:"198.51.100.7",to:"10.10.30.18",tcp:["9443"],sourceList:"Support"}];
 expect(checkPlan(c)).toEqual([]);
 for(const entry of ["192.0.2.40","203.0.113.0/24"]){
   c.addressLists[0].entries=[entry];
   const rules=generateNftablesRuleset(c,zones);
   const protectedPaths=rules.split("\n").filter(l=>/10\.10\.30\.(15|18)\b/.test(l)&&/dnat to|ct status dnat accept/.test(l));
   expect(protectedPaths).toHaveLength(4);
   for(const line of protectedPaths) expect(line).toContain("ip saddr { "+entry+" }");
 }
 c.forwards[0].sources=sources;
 expect(checkPlan(c).join()).toContain("either an address list");
 delete c.forwards[0].sources;
 c.addressLists=[];
 expect(checkPlan(c).filter(e=>e.includes("Unknown source address list"))).toHaveLength(2);
});
