import type {Plan} from "./gateway";

export type Zone = { vlan:number; device:string; trunk:string; address:string; network:string };
export type ServiceRule = {
  via:string; action:"accept"|"drop"|"forward"; protocol:"tcp"|"udp"; host:number; target:number; source:string;
};
export type AccessRule = Omit<ServiceRule,"action"> & {action:ServiceRule["action"]|"outbound"};
export type ServiceZone = {zone:Zone;rules:ServiceRule[]};

/** Only construct a proposal. The gateway owns validation, conflict checks, trial and rollback. */
export function serviceDraft(current:Plan, name:string, {zone,rules}:{zone:Zone;rules:AccessRule[]}): Plan {
  const plan = structuredClone(current);
  const trunk = plan.ports.find(p=>p.portId===zone.trunk && p.role==="VLAN_TRUNK");
  if (!trunk) throw Error("Assign the approved trunk in Network → Interfaces first.");
  const [to, prefix] = zone.address.split("/");
  const bits = to.split(".").reduce((a,v)=>a*256+Number(v),0);
  const base = (bits & (-1 << (32-Number(prefix)))) >>> 0;
  const subnet = [24,16,8,0].map(n=>(base>>>n)&255).join(".")+"/"+prefix;
  const targetNetwork = "vlan"+zone.vlan;
  const existing = trunk.tags?.find(t=>t.id===zone.vlan);
  if (existing) {
    if (existing.service!=="LAN" || existing.off || existing.subnet!==subnet || existing.dhcp!==false || existing.internet)
      throw Error("Check the service VLAN, reserved subnet and DHCP settings first.");
  } else {
    if (plan.ports.some(p=>p.vlanIds.includes(zone.vlan))) throw Error("VLAN already assigned elsewhere.");
    trunk.vlanIds.push(zone.vlan);
    (trunk.tags??=[]).push({id:zone.vlan,subnet,service:"LAN",dhcp:false,internet:false});
  }
  const list = (id:string, address:string) => {
    const lists = plan.addressLists ??= [];
    if (lists.some(l=>l.name.toLowerCase()===id.toLowerCase())) throw Error("Address list name already used. Check the existing policy.");
    lists.push({name:id,entries:[address]});
    return id;
  };
  const stem = "svc-"+name.slice(0,16)+"-"+zone.vlan;
  let dest:string|undefined;
  for (const [i,r] of rules.entries()) {
    const id = stem+"-"+(i+1);
    if (r.action==="forward") {
      if (!plan.ports.some(p=>p.portId===r.via && p.role==="WAN")) throw Error("Select an internet line for each port forward.");
      (plan.forwards??=[]).push({name:id,wan:r.via,protocol:r.protocol,port:r.host,to,toPort:r.target,
        targetNetwork,sources:[r.source]});
    } else {
      dest ??= list(stem,to);
      const remote=list(id,r.source);
      if(r.action==="outbound"){
        plan.rules.push({name:id,from:targetNetwork,to:r.via,sourceList:dest,
          destinationList:remote,action:"accept",protocol:r.protocol,port:r.target});
      }else{
        plan.rules.push({name:id,from:r.via,to:targetNetwork,sourceList:remote,
          destinationList:dest,action:r.action,protocol:r.protocol,port:r.target});
      }
    }
  }
  return plan;
}
