import {expect,it} from "vitest";
import {firstBootPlan} from "../src/gateway.js";
import {DEFAULT_ZONE_CONFIG as zones} from "../src/types.js";
import {checkPlan} from "../src/plan.js";
import {describeChanges} from "../src/describe.js";
import {generateNftablesRuleset} from "../src/generators/nftables.js";
import {inHours,modern} from "../src/objects.js";
import type {PortsConfig} from "../src/types.js";

function fixture(){
 const c=firstBootPlan(["port1","port2","port3","port4","port5","port6"],zones);
 c.ports[0].staticWan={address:"198.51.100.2/28",gateway:"198.51.100.1",dns:["9.9.9.9"]};
 c.ports[3]={portId:"port4",interfaceName:"port4",role:"LAN",mode:"ACCESS",vlanIds:[],subnet:"10.10.60.0/24",internet:false};
 c.zones=[{name:"Media",networks:["vlan30","port4"]}];
 return c;
}
const vip={name:"Receiver",address:"198.51.100.6",protocol:"tcp" as const,port:8443,to:"10.10.30.15",toPort:443,targetNetwork:"vlan30",sources:["192.0.2.0/24"]};
it("turns saved zones and weekly hours into the ones used now",()=>{
 const {zones:_,...c}=fixture(),rule={from:"vlan30",to:"port5",protocol:"tcp",port:443,action:"accept"};
 const saved={...c,securityZones:[{name:"Media",members:["vlan30","port4"]}],rules:[
  {...rule,window:{days:[6],start:1320,end:120}},{...rule,port:80,window:{days:[6],start:1320,end:120}},{...rule,port:22,window:{days:[2,1],start:0,end:30}},{...rule,action:"drop"}]};
 const now=JSON.parse(JSON.stringify({plan:saved}),modern).plan as PortsConfig;
 expect(checkPlan(now)).toEqual([]);
 expect(now.zones).toEqual([{name:"Media",networks:["vlan30","port4"]}]);
 expect(now.schedules).toEqual([{name:"Weekly hours 1",days:[6],from:"22:00",to:"02:00",timeZone:"UTC"},{name:"Weekly hours 2",days:[1,2],from:"00:00",to:"00:30",timeZone:"UTC"}]);
 expect(now.rules!.map(r=>r.when)).toEqual(["Weekly hours 1","Weekly hours 1","Weekly hours 2",undefined]);
 expect(JSON.stringify(now)).not.toMatch(/securityZones|window/);
 expect(["2026-12-12T21:59","2026-12-12T22:00","2026-12-13T01:59","2026-12-13T02:00","2026-12-13T22:00"].map(at=>inHours(now.schedules![0],Date.parse(at+"Z")))).toEqual([false,true,true,false,false]);
 expect(modern("",now)).toBe(now);
});
it("lets one policy name a whole zone",()=>{
 const c=fixture();c.rules=[{from:"zone:Media",to:"port5",protocol:"tcp",port:443,action:"drop"}];
 expect(checkPlan(c)).toEqual([]);
 const nft=generateNftablesRuleset(c,zones);
 for (const id of ["port4","vlan30"])expect(nft).toMatch(new RegExp('iifname "' + id + '" oifname "port5" .*tcp dport 443 counter drop'));
});
it("rejects mixed guest zones, unknown VLANs and ambiguous names",()=>{
 for(const [name,networks] of [["Other",["port2","port5"]],["Other",["vlan32"]],["media",["port5"]]] as const){
 const c=fixture();c.zones!.push({name,networks:[...networks]});expect(checkPlan(c).length).toBeGreaterThan(0);
 }
});
it("blocks before translation then restores source-limited access on the selected VLAN",()=>{
 const c=fixture();c.forwards=[{...vip,off:true}];
 expect(checkPlan(c)).toEqual([]);
 const rules=generateNftablesRuleset(c,zones);
 expect(rules).toContain('iifname "port1" ip daddr 198.51.100.6 tcp dport 8443 counter drop;');
 expect(rules).not.toContain("dnat to 10.10.30.15");
 expect(rules).not.toContain("ip daddr 10.10.30.15");
 // Another one uses the same port now, so the old one must not close it.
 expect(generateNftablesRuleset({...c,forwards:[{...vip,off:true},{...vip,name:"New",to:"10.10.30.16"}]},zones)).not.toContain("blocked_vips");
 const next={...c,forwards:[vip]};
 expect(checkPlan(next)).toEqual([]);
 expect(describeChanges(c,next).join()).toBe("Change port forward “Receiver”: 198.51.100.6 TCP 8443 → "+"TV network 30 10.10.30.15:443, only from 192.0.2.0/24");
 const open=generateNftablesRuleset(next,zones);
 expect(open).not.toContain("blocked_vips");
 expect(open).toMatch(/ip daddr 198\.51\.100\.6 .*192\.0\.2\.0\/24.*tcp dport 8443 dnat to 10\.10\.30\.15:443/);
 expect(open).toMatch(/oifname "vlan30".*192\.0\.2\.0\/24.*ct status dnat .*accept/);
});
it("rejects wrong VLAN and ambiguous external service bindings",()=>{
 const c=fixture();
 c.forwards=[{...vip,targetNetwork:"port5"}];expect(checkPlan(c).join()).toContain("outside the selected network");
 c.forwards=[{...vip,address:undefined},vip];expect(checkPlan(c).join()).toContain("line-wide");
 c.forwards.pop();c.mappings=[{name:"Camera",wan:"port1",address:vip.address,to:"10.10.40.10",tcp:["8440-8450"]}];
 expect(checkPlan(c).join()).toContain("one-to-one service");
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
   const protectedPaths=rules.split("\n").filter(l=>/10\.10\.30\.(15|18)\b/.test(l)&&/dnat to|ct status dnat .*accept/.test(l));
   expect(protectedPaths).toHaveLength(4);
   for(const line of protectedPaths) expect(line).toContain("ip saddr { "+entry+" }");
 }
 c.forwards[0].sources=sources;
 expect(checkPlan(c).join()).toContain("either an address list");
 delete c.forwards[0].sources;
 c.addressLists=[];
 expect(checkPlan(c).filter(e=>e.includes("Unknown source address list"))).toHaveLength(2);
});
