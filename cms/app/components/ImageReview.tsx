"use client";

import {useEffect,useState} from "react";
import {Upload,ShieldCheck,ArrowUpRight} from "lucide-react";
import {api} from "../lib/api";
import {useCmsAuth} from "../providers/CmsAuthProvider";
import type {State, Preview, Plan} from "../lib/gateway";
import {serviceDraft,type ServiceZone,type Zone,type ServiceRule} from "../lib/workload-plan";
import s from "./serviceCatalog.module.css";

const images="/api/ops/workloads/images", gateway="/api/network/gateway";
type Ticket={id:string;name:string;size:number;cpu:number;memory:number;uid:number;zone:Zone|null;rules:ServiceRule[];
  expires:number;submittedBy:string;mine:boolean;sha256:string|null};
type Queue={zones:Zone[];pending:Ticket[]};
function description(z:Zone){return "VLAN "+z.vlan+" · "+z.trunk+" · "+z.address+" · "+z.network}
function Rules({rules}:{rules:ServiceRule[]}){
  return <ol>{rules.map((r,i)=><li key={i}>{r.action.toUpperCase()} · {r.via} · {r.source} → {r.action==="forward"?r.host+" → ":""}{r.target}/{r.protocol}</li>)}</ol>
}

export function NetworkProposal({name,spec}:{name:string;spec:ServiceZone}){
  const {token}=useCmsAuth();
  const [draft,set]=useState<{plan:Plan;base:string;changes:string[]}>();
  const [notice,tell]=useState(""),[busy,lock]=useState(false);
  async function run(){
    if(!token||busy)return;
    lock(true);tell("");
    try{
      const state=await api<State>(token,gateway);
      if(state.pending||state.draft)throw Error("Finish the current gateway trial or draft first.");
      if(!draft){
        const plan=serviceDraft(state.config,name,spec),base=state.base;
        const {changes}=await api<Preview>(token,gateway,{method:"POST",body:{action:"preview",base,plan}});
        set({base,plan,changes});
      }else{
        if(state.base!==draft.base)throw Error("Gateway changed. Preview again.");
        await api(token,gateway,{method:"POST",body:{action:"saveDraft",base:draft.base,plan:draft.plan}});
        set(undefined);tell("Draft saved. Review, apply and confirm under Network before starting.");
      }
    }catch(e){set(undefined);tell((e as Error).message)}finally{lock(false)}
  }
  return <div className={s.policy}>
    <strong>{description(spec.zone)}</strong><Rules rules={spec.rules}/>
    <p>Review existing rules and same-VLAN access. Routed rules stay in place after container removal.</p>
    {draft&&<ul>{draft.changes.map((v,i)=><li key={i}>{v}</li>)}</ul>}
    <footer><button type="button" disabled={busy} onClick={run}>{draft?"Save gateway draft":"Preview network changes"}</button>
    <a className="btn" href="/network/interfaces">Network <ArrowUpRight size={16}/></a></footer>
    {notice&&<p role="status">{notice}</p>}
  </div>
}

function read(blob:Blob){
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result).split(",")[1]);
    reader.onerror=()=>reject(Error("Cannot read image archive."));
    reader.readAsDataURL(blob);
  });
}

export function ImageReview({version,refresh}:{version:number;refresh:()=>void}){
  const {token}=useCmsAuth();
  const [queue,update]=useState<Queue>(),[open,show]=useState(false);
  const [busy,lock]=useState(false),[message,tell]=useState(""),[error,warn]=useState("");
  const [vlan,select]=useState(""),[rules,edit]=useState<ServiceRule[]>([]);
  const [progress,report]=useState(0);
  useEffect(()=>{
    if(!token||busy)return;
    const controller=new AbortController();
    api<Queue>(token,images,{signal:controller.signal}).then(update).catch(()=>{if(!controller.signal.aborted)update(undefined)});
    return ()=>controller.abort();
  },[token,version,busy]);
  async function submit(body:object,archive?:File){
    if(!token||busy)return;
    lock(true);warn("");tell("");report(0);
    try{
      const {id}=await api<{id:string}>(token,images,{method:"POST",body});
      if(archive){
        let offset=0;
        while(offset<archive.size){
          const part=archive.slice(offset,offset+524288);
          const result=await api<{offset:number}>(token,images,{method:"PUT",body:{id,offset,data:await read(part)}});
          if(result.offset!==offset+part.size)throw Error("Upload interrupted. Discard the incomplete request before retrying.");
          offset=result.offset;report(offset/archive.size);
        }
        await api(token,images,{method:"POST",body:{id,action:"finish"}});
        show(false);select("");edit([]);tell("Uploaded. A different administrator must approve this image.");
      }else tell("sha256" in body?"Template approved. Create a stopped container when ready.":"Request discarded.");
      refresh();
    }catch(e){warn((e as Error).message)}finally{lock(false);report(0)}
  }
  function change(i:number,patch:Partial<ServiceRule>){
    edit(rules.map((r,j)=>j===i?{...r,...patch}:r));
  }
  return <div className={s.editor}>
    <footer><ShieldCheck size={22}/><h2>Image approval {queue&&"· "+queue.pending.length+" pending"}</h2>
      <button type="button" disabled={busy||!queue} onClick={()=>show(!open)}><Upload size={16}/>{open?"Close import":"Import image"}</button></footer>
    {!queue&&<p role="status">Image review needs a connected workload manager with import support. Refresh to retry.</p>}
    {open&&queue&&<form onSubmit={e=>{
      e.preventDefault();
      const data=new FormData(e.currentTarget),file=data.get("file") as File;
      if(!file.size||file.size>536870912){warn("Choose a non-empty archive up to 512 MiB.");return}
      void submit({action:"begin",name:data.get("name"),size:file.size,uid:Number(data.get("uid")),cpu:Number(data.get("cpu")),
        memory:Number(data.get("memory")),vlan:vlan?Number(vlan):null,rules},file);
    }}>
      <p>One Linux image from docker save · uncompressed .tar up to 512 MiB · temporary storage. Verify vendor provenance and scan for vulnerabilities before import.</p>
      <fieldset disabled={busy}>
        <label>Image archive<input name="file" type="file" accept=".tar" required/></label>
        <label>Template name<input name="name" pattern="[a-z][a-z0-9\-]{0,39}" required placeholder="pms-east"/></label>
        <label>Non-root UID<input name="uid" type="number" min={1} max={65535} defaultValue={1000} required/></label>
        <label>Memory limit (MiB)<input name="memory" type="number" min={32} max={32768} defaultValue={128} required/></label>
        <label>CPU limit (cores)<input name="cpu" type="number" min={0.1} max={16} step="any" defaultValue={0.5} required/></label>
        <label>Service VLAN<select aria-label="Service VLAN" value={vlan} onChange={e=>{select(e.target.value);edit([])}}>
          <option value="">Isolated · no network</option>
          {queue.zones.map(z=><option key={z.vlan} value={z.vlan}>{description(z)}</option>)}
        </select></label>
      </fieldset>
      {!queue.zones.length&&<p>To enable networking, provision a dedicated service VLAN on the appliance.</p>}
      {vlan&&<div className={s.policy}><h2>Firewall &amp; port forwarding</h2>
        <p>Use an ingress port or VLAN for routed traffic and a WAN port for forwards. Check the gateway preview for existing rules. These settings never apply automatically.</p>
        {rules.map((r,i)=><fieldset key={i} disabled={busy}>
          <label>Action<select aria-label="Action" value={r.action} onChange={e=>change(i,{action:e.target.value as ServiceRule["action"]})}>
            <option value="accept">Allow</option><option value="drop">Deny</option><option value="forward">Port forward</option></select></label>
          <label>Ingress<input required pattern={r.action==="forward"?"port[1-6]":"port[1-6]|vlan[1-9][0-9]{0,3}"} placeholder="port1" value={r.via} onChange={e=>change(i,{via:e.target.value})}/></label>
          <label>Source IP or CIDR<input required placeholder="10.10.40.10/32" value={r.source} onChange={e=>change(i,{source:e.target.value})}/></label>
          <label>Protocol<select aria-label="Protocol" value={r.protocol} onChange={e=>change(i,{protocol:e.target.value as ServiceRule["protocol"]})}><option value="tcp">TCP</option><option value="udp">UDP</option></select></label>
          {r.action==="forward"&&<label>WAN port<input type="number" required min={20000} max={29999} value={r.host||""} onChange={e=>change(i,{host:Number(e.target.value)})}/></label>}
          <label>Container port<input type="number" required min={1} max={65535} value={r.target||""} onChange={e=>change(i,{target:Number(e.target.value)})}/></label>
          <button type="button" onClick={()=>edit(rules.filter((_,j)=>j!==i))}>Remove rule {i+1}</button>
        </fieldset>)}
        <button type="button" disabled={busy||rules.length>=16} onClick={()=>edit([...rules,{action:"accept",via:"",source:"",protocol:"tcp",target:0,host:20000}])}>Add rule</button>
      </div>}
      <footer><button className={s.apply} disabled={busy}>Submit for review</button>{busy&&<progress value={progress} max={1}/>}</footer>
    </form>}
    {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
    {queue?.pending.map(t=><form className={s.policy} key={t.id} onSubmit={e=>{
      e.preventDefault();
      if(t.sha256&&!t.mine)void submit({action:"approve",id:t.id,sha256:String(new FormData(e.currentTarget).get("digest")).trim().toLowerCase()});
    }}>
      <h2>{t.name} · {t.sha256?"Awaiting approval":"Incomplete upload"}</h2>
      <p>Submitted by {t.submittedBy} · expires {new Date(t.expires*1000).toLocaleString()}</p>
      <p>{t.size.toLocaleString()} bytes · UID {t.uid} · {t.memory} MiB · {t.cpu} cores · {t.zone?description(t.zone):"Isolated"}</p>
      <Rules rules={t.rules}/>
      {t.sha256&&<p>Archive SHA-256 <code>{t.sha256}</code></p>}
      {t.mine&&t.sha256&&<p>A different administrator must approve this request.</p>}
      {t.sha256&&!t.mine&&<label>SHA-256 from a trusted source<input name="digest" required pattern="[A-Fa-f0-9]{64}" autoComplete="off"/></label>}
      <footer><button type="button" disabled={busy} onClick={()=>{if(confirm("Discard this staged image?"))void submit({action:"reject",id:t.id})}}>Discard request</button>
      {t.sha256&&!t.mine&&<button className={s.apply} disabled={busy}>Approve template</button>}</footer>
    </form>)}
  </div>
}
