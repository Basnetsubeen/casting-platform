"use client";

import {useEffect,useState} from "react";
import {ArrowUpRight, Cable, ChevronDown, Network, ShieldCheck} from "lucide-react";
import {useCmsAuth} from "../providers/CmsAuthProvider";
import {api} from "../lib/api";
import {networksOf,lines,members,type State,type Preview,type Plan} from "../lib/gateway";
import {serviceDraft,type AccessRule,type Zone} from "../lib/workload-plan";
import {ServiceNetworks} from "./ImageReview";
import s from "./serviceNetwork.module.css";

const images="/api/ops/workloads/images", gateway="/api/network/gateway";
const presets={
  radius:{name:"FreeRADIUS",port:1812,note:"Permit the approved NAS address only. Configure its shared secret and users in the protected site files. The local Status-Server check does not test client access."},
  snmp:{name:"SNMPv3",port:1161,note:"Allow only your monitoring station. Use hotelMonitor with SHA-256 and AES. Enrol credentials through the protected state volume."},
  pms:{name:"PMS adapter",port:5001,note:"Choose the TCP destination and port supplied by your PMS. Check the active adapter and outbox before changing the hotel connection."},
};
type Catalog=keyof typeof presets;
type Queue={zones:Zone[];uplinks:{parent:string;trunk:string;first:number;last:number;pool:string}[]};
type Connection={revision:string;vlan:number|null;policy:"aligned"|"review"|null};
type Props={service?:Catalog;name:string;fixed?:Zone;network?:string};
type Peer={via:string;source:string;target:number};
const links=[["VLANs","/network/networks"],["Static routes","/network/routes"],["Firewall","/security/policies"],
  ["Addresses","/security/addresses"],["NAT & forwarding","/security/nat"],["Interfaces","/network/interfaces"]];

function peers(plan:Plan,zone:Zone,service:Catalog):Peer[]{
  const target="vlan"+zone.vlan;
  const outbound=service==="pms";
  const list=(name?:string)=>plan.addressLists?.find(l=>l.name===name)?.entries??[];
  return plan.rules.filter(r=>!r.off&&r.action==="accept"&&[r.to,r.from].some(v=>members(plan,v).includes(target))).map(r=>{
    const hosts=list(outbound?r.destinationList:r.sourceList);
    const local=list(outbound?r.sourceList:r.destinationList);
    if(hosts.length!==1||local.length!==1||local[0]!==zone.address.split("/")[0]||!r.port||r.when||r.until||r.portEnd||
        (outbound?r.from!==target||r.protocol!=="tcp":r.to!==target||r.protocol!=="udp"||r.port!==presets[service].port))
      throw Error("Review the effective firewall policy. Only exact, private service rules can be connected.");
    return {via:outbound?r.to:r.from,source:hosts[0],target:r.port};
  });
}

function Panel({service,name,fixed,network}:Props){
  const {token}=useCmsAuth();
  const [revision,reload]=useState(0),[state,read]=useState<State>(),[queue,inventory]=useState<Queue>();
  const [connection,connect]=useState<Connection>(),[why,explain]=useState("");
  const [tag,select]=useState(""),[rules,setRules]=useState<AccessRule[]>([]);
  const [error,warn]=useState(""),[message,tell]=useState(""),[busy,lock]=useState(false);
  const [preview,review]=useState<{plan:Plan;changes:string[]}>(),[confirm,ask]=useState<Peer[]>();
  const preset=service&&presets[service];
  const zone=fixed??queue?.zones.find(z=>String(z.vlan)===tag);
  const target=zone?"vlan"+zone.vlan:null;
  const policies=state?.config.rules.filter(r=>r.from===target||r.to===target)??[];
  const translations=state?.config.forwards?.filter(f=>f.targetNetwork===target)??[];
  const attached=connection?.vlan!=null;
  const active=state?.config;
  const networks=active?networksOf(active).filter(n=>["PMS","LAN","CORPORATE"].includes(n.role)&&!n.settings.off&&n.vlan!==zone?.vlan):[];
  const wans=active?lines(active):[];
  useEffect(()=>{
    if(!token)return;
    const controller=new AbortController(),signal=controller.signal;
    read(undefined);inventory(undefined);connect(undefined);review(undefined);ask(undefined);explain("");
    api<State>(token,gateway,{signal}).then(read).catch(e=>{if(!signal.aborted)warn(e.message)});
    if(service){
      api<Queue>(token,images,{signal}).then(inventory).catch(e=>{if(!signal.aborted)warn(e.message)});
      api<Connection>(token,images,{method:"POST",body:{action:"connection",service},signal})
        .then(r=>{if(!signal.aborted){connect(r);if(r.vlan)select(String(r.vlan));}})
        .catch(e=>{if(!signal.aborted)explain(e.message)});
    }
    return ()=>controller.abort();
  },[token,service,revision]);

  async function run(fn:()=>Promise<void>){
    if(!token||busy)return;
    lock(true);warn("");tell("");
    try{await fn()}catch(e){warn((e as Error).message);review(undefined);ask(undefined)}
    finally{lock(false)}
  }
  function refresh(){reload(v=>v+1);setRules([])}
  function change(i:number,value:Partial<AccessRule>){
    setRules(rules.map((r,j)=>i===j?{...r,...value}:r));
  }
  const dirty=!!state?.draft||!!state?.pending;
  return <div className={s.panel}>
    <nav>{[...links,...(service==="pms"?[["PMS settings","/system/pms"]]:[])].map(([label,path])=>
      <a key={path} href={path}>{label}<ArrowUpRight size={15}/></a>)}</nav>
    <div className={s.bar}><strong><Network size={17}/> {preset?.name??name}</strong>
      <span>{!service?(fixed?.network??network??"Isolated"):attached?"Attached · VLAN "+connection?.vlan:connection?"Isolated":"Attachment unverified"}</span>
      <button type="button" disabled={busy} onClick={()=>{warn("");tell("");refresh()}}>Refresh</button>
    </div>
    {connection?.policy==="review"&&<p role="alert">The active address or gateway policy needs review. Check Interfaces and Firewall, or disconnect the service.</p>}
    {preset&&<p>{preset.note}</p>}
    {!service&&!fixed&&<p className={s.note}>This profile has no reviewed service VLAN. Its network is fixed by the approved template. To change it, import a replacement with the required service network and review the new profile before cutover.</p>}
    {service&&<ol className={s.steps}><li>Reserve VLAN</li><li>Review rules</li><li>Confirm in Interfaces</li><li>Connect</li></ol>}
    {why&&<p className={s.note}>Connection unavailable · {why} Gateway planning remains available once a service network is provisioned.</p>}
    {queue&&<><ServiceNetworks queue={queue} busy={busy} onSubmit={body=>void run(async()=>{
      await api(token!,images,{method:"POST",body});refresh();tell("Service VLAN provisioned. Select the reservation below.");
    })}/>
      <label>Service VLAN<select disabled={attached||busy} value={tag} onChange={e=>{select(e.target.value);review(undefined);setRules([]);ask(undefined)}}>
        <option value="">Choose a dedicated network</option>
        {queue.zones.map(z=><option key={z.vlan} value={z.vlan}>VLAN {z.vlan} · {z.address} · {z.trunk}</option>)}
      </select></label></>}
    {dirty&&<p className={s.note}>Finish or discard the existing gateway draft or trial in Interfaces first.</p>}
    {state?.simulation&&<p className={s.note}>Gateway simulator · hardware attachment is disabled.</p>}
    {zone&&state&&active&&<>
      <p><b>{zone.address}</b> · {zone.device} → {zone.trunk} · Private VLAN {zone.vlan} · DHCP off</p>
      <details className={s.ledger}>
        <summary>Current gateway policy · {policies.length} rules · {translations.length} forwards</summary>
        {policies.map((r,i)=><p key={i}>{r.off?"Disabled":r.action==="drop"?"Block":"Allow"} · {r.from} → {r.to} · {r.protocol} {r.port} · {r.sourceList||"Any source"} → {r.destinationList||"Any destination"}</p>)}
        {translations.map((f,i)=><p key={i}>{f.off?"Disabled":f.wan} · {f.protocol} {f.port} → {f.to}:{f.toPort}</p>)}
        <p>Edit or remove these entries in Firewall or NAT &amp; forwarding. Draft changes below are additions.</p>
      </details>
      <p>Use a dedicated switch VLAN. Devices on the same VLAN bypass routed firewall rules.</p>
      <form key={zone.vlan} onChange={()=>{review(undefined);ask(undefined)}} onSubmit={e=>{
        e.preventDefault();
        const data=new FormData(e.currentTarget);
        void run(async()=>{
          const now=await api<State>(token!,gateway);
          if(now.base!==state.base||now.draft||now.pending)throw Error("Gateway changed. Refresh before continuing.");
          if(preview){
            await api(token!,gateway,{method:"POST",body:{action:"saveDraft",base:state.base,plan:preview.plan}});
            refresh();tell("Draft saved. Review, apply and confirm in Interfaces. Return here and refresh before connecting.");
            return;
          }
          if(service&&rules.some(r=>Number((r.source.split("/")[1]??32))<24))throw Error("Use specific client addresses or a /24 or narrower network.");
          let seq=0;
          while(active.addressLists?.some(list=>list.name.startsWith("svc-access-"+seq+"-"+zone.vlan)))seq++;
          const key="access-"+seq;
          const plan=serviceDraft(active,key,{zone,rules});
          if(data.get("destination"))plan.routes.push({destination:String(data.get("destination")),
            gateway:String(data.get("hop")),metric:Number(data.get("metric")),portId:String(data.get("routePort"))});
          const result=await api<Preview>(token!,gateway,{method:"POST",body:{action:"preview",base:state.base,plan}});
          if(!result.changes.length)throw Error("No network changes. Check the existing policy.");
          review({plan,changes:result.changes});
        });
      }}>
        <fieldset disabled={busy||dirty}>
          <legend>Access rules · first match wins</legend>
          {rules.map((r,i)=><div className={s.grid} key={i}>
            <label>Direction<select value={r.action} onChange={e=>{
              const action=e.target.value as AccessRule["action"];
              change(i,{action,via:(action==="forward"?wans[0]?.portId:networks[0]?.id)??""});
            }}>
              {service!=="pms"&&<option value="accept">Allow inbound</option>}
              {service!=="pms"&&<option value="drop">Block inbound</option>}
              {(!service||service==="pms")&&<option value="outbound">Allow outbound</option>}
              {!service&&<option value="forward">WAN port forward</option>}
            </select></label>
            <label>Interface<select required value={r.via} onChange={e=>change(i,{via:e.target.value})}>
              <option value="">Choose interface</option>
              {r.action==="forward"?wans.map(p=><option key={p.portId}>{p.portId}</option>):
                networks.map(n=><option key={n.id} value={n.id}>{n.id} · {n.subnet}</option>)}
            </select></label>
            <label>{r.action==="outbound"?"Destination":"Source"} IP / CIDR<input required maxLength={18} value={r.source}
              placeholder="10.20.0.5/32" onChange={e=>change(i,{source:e.target.value.trim()})}/></label>
            <label>Protocol<select disabled={!!service} value={r.protocol} onChange={e=>change(i,{protocol:e.target.value as "udp"|"tcp"})}><option>udp</option><option>tcp</option></select></label>
            <label>Target port<input required type="number" min={1} max={65535} disabled={!!service&&service!=="pms"} value={r.target||""} onChange={e=>change(i,{target:Number(e.target.value)})}/></label>
            {r.action==="forward"&&<label>WAN port<input required type="number" min={20000} max={29999} value={r.host||""} onChange={e=>change(i,{host:Number(e.target.value)})}/></label>}
            <button type="button" onClick={()=>{review(undefined);setRules(rules.filter((_,j)=>j!==i))}}>Remove rule</button>
          </div>)}
          <button type="button" disabled={rules.length>=16} onClick={()=>{
            review(undefined);ask(undefined);
            setRules([...rules,{action:service==="pms"?"outbound":"accept",target:preset?.port??443,protocol:service&&service!=="pms"?"udp":"tcp",
              via:networks[0]?.id??"",source:"",host:21000+rules.length}]);
          }}>Add access rule</button>
          <details><summary>Optional static route</summary>
            <div className={s.grid}>
              <label>Access port<select name="routePort">{networks.filter(n=>!n.vlan).map(n=><option key={n.id} value={n.id}>{n.id} · {n.subnet}</option>)}</select></label>
              <label>Destination CIDR<input name="destination" placeholder="10.30.0.0/24"/></label>
              <label>Next hop<input name="hop" placeholder="10.20.0.2"/></label>
              <label>Metric<input name="metric" type="number" defaultValue={10} min={1} max={65535}/></label>
            </div>
          </details>
          {preview&&<div className={s.preview}><strong>Review gateway changes</strong>
            <ul>{preview.changes.map((v,i)=><li key={i}>{v}</li>)}</ul></div>}
          <button className={s.apply}>{preview?"Save gateway draft":"Preview gateway changes"}</button>
        </fieldset>
      </form>
    </>}
    {connection&&service&&(attached||(zone&&state))&&<div className={s.attachment}>
        <strong><ShieldCheck size={18}/> Confirmed gateway access</strong>
        <p>Connect only after commissioning the service. Detaching interrupts network access to this service. Gateway policies are retained.</p>
        {confirm&&<>{confirm.map((p,i)=><p key={i}>{p.via} · {p.source} · {p.target}/{service==="pms"?"tcp":"udp"}</p>)}
          <button type="button" onClick={()=>ask(undefined)}>Cancel</button></>}
        <button type="button" disabled={busy||(!attached&&(dirty||state?.simulation||!!rules.length||!!preview))} onClick={()=>void run(async()=>{
          if(!confirm){
            const list=attached?[]:peers(state!.config,zone!,service);
            if(!attached&&!list.length)throw Error("Apply a specific access rule first.");
            ask(list);return;
          }
          await api(token!,images,{method:"POST",body:{action:attached?"detach":"attach",service,vlan:connection.vlan??zone!.vlan,
            revision:connection.revision,...(!attached&&{peers:confirm})}});
          refresh();tell(attached?"Service detached.":"VLAN attached. Test access from the approved client.");
        })}>{confirm?"Confirm ":"Review "}{attached?"disconnect":"connection"}</button>
      </div>}
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
  </div>;
}

export function ServiceNetwork(props:Props){
  const [open,set]=useState(false);
  return <section className={s.box}>
    <button type="button" aria-expanded={open} onClick={()=>set(!open)}><Cable size={18}/> Configure network <ChevronDown size={16}/></button>
    {open&&<Panel {...props}/>}
  </section>;
}
