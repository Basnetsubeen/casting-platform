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
  publisher?:string;keyHash?:string;scan?:{passed:boolean;unsupported:boolean;database:number;scanned:number;counts:Record<string,number>;findings:string[]};
  expires:number;submittedBy:string;mine:boolean;sha256:string|null};
type ImageHealth = {
  image:string; names:string[]; state:"pending"|"queued"|"scanning"|"clear"|"review"|"failed"|"stale";
  error:string|null; scanned:number|null; database:number|null; counts:Record<string,number>|null;
  unsupported:boolean; findings:string[];
};
const states = {pending:"Due",queued:"Queued",scanning:"Scanning",clear:"No blocking findings",
  review:"Review needed",failed:"Scan failed",stale:"Feed unavailable"};
function ImageMonitor({queue,busy,rescan,retire}:{queue:Queue;busy:boolean;rescan:(image:string)=>void;retire:(image:string,name:string)=>void}){
  const [confirm,setConfirm]=useState("");
  const flagged=queue.monitored.filter(row=>row.state==="review"||row.state==="failed"||row.state==="stale"||row.findings.length);
  return <section className={s.monitor} aria-label="Image monitoring">
    <div className={s.monitorTitle}>
      <h2>Image monitoring</h2>
      <span data-warn={flagged.length>0}>{flagged.length} need attention</span>
    </div>
    <p>Checks every 24 hours and after feed updates. Findings do not stop running containers.</p>
    {queue.patches?.map(job=><article className={s.scanRow} key={job.id}>
      <div className={s.monitorTitle}><strong>Fleet patch window</strong>
        <span data-warn={Date.parse(job.ends)<=Date.now()}>{Date.parse(job.ends)<=Date.now()?"Overdue":Date.parse(job.starts)<=Date.now()?"Due now":"Scheduled"}</span></div>
      <p>{new Date(job.starts).toLocaleString()} – {new Date(job.ends).toLocaleString()}</p>
      <p style={{overflowWrap:"anywhere"}}>Replace {job.source} with {job.replacement}</p>
      <p>Check service dependencies and backups before maintenance. Use the approved template, keep profile names, retire the old image and rescan the replacement. Fleet checks the next reports.</p>
    </article>)}
    {!queue.monitored.length&&<p>No approved images to monitor.</p>}
    {queue.monitored.map(row=><div className={s.scanRow} key={row.image}>
      <div className={s.monitorTitle}>
        <strong>{row.names.join(" / ")}</strong>
        <span data-warn={flagged.includes(row)}>{states[row.state]}</span>
      </div>
      {row.error&&<p role="alert">{row.error}</p>}
      {row.scanned&&row.database&&row.counts&&<>
        <p>Last result · {new Date(row.scanned*1000).toLocaleString()} · Feed {new Date(row.database*1000).toLocaleDateString()}</p>
        <div className={s.counts}>{Object.entries(row.counts).map(([level,n])=>
          <span key={level} data-warn={n>0&&["HIGH","CRITICAL","UNKNOWN"].includes(level)}>{level} {n}</span>)}</div>
      </>}
      {row.unsupported&&<p role="alert">The image operating system is out of support.</p>}
      <details>
        <summary>Image ID and findings</summary>
        <code>{row.image}</code>
        {row.findings.length>0&&<>
          <p>First blocking findings · ID, package and fixed version</p>
          <ul>{row.findings.map((text,i)=><li key={i}>{text}</li>)}</ul>
          <p>Obtain a patched, signed image and submit it for independent approval.</p>
        </>}
      </details>
      <button type="button" disabled={busy||!queue.database||["scanning","queued"].includes(row.state)}
        onClick={()=>rescan(row.image)}>Scan again</button>
      {row.state==="review" && row.names.every(n=>n.startsWith("template · ")) &&
        row.names.map(label=>{
          const name=label.slice("template · ".length),key=row.image+name;
          return confirm===key ? <div key={key}>
            <p>Archive the blocked template {name}? Creating containers from it will be unavailable. The image and data stay on this appliance.</p>
            <button type="button" disabled={busy} onClick={()=>setConfirm("")}>Cancel</button>
            <button type="button" disabled={busy} onClick={()=>{setConfirm("");retire(row.image,name)}}>Confirm retirement</button>
          </div> : <button key={key} type="button" disabled={busy} onClick={()=>setConfirm(key)}>Retire {name}</button>
        })}
    </div>)}
  </section>
}

type Queue={patches?:{id:string;source:string;replacement:string;starts:string;ends:string}[];monitored:ImageHealth[];publishers:Record<string,string>;database:number|null;uplinks:{parent:string;trunk:string;first:number;last:number;pool:string}[];zones:Zone[];pending:Ticket[]};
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

export function ServiceNetworks({queue,busy,onSubmit}:{queue:Pick<Queue,"zones"|"uplinks">;busy:boolean;onSubmit:(body:object)=>void}){
  const [index,choose]=useState(0);
  const [review,preview]=useState<{address:string;vlan:number;parent:string}>();
  const link=queue.uplinks[index];
  return <details className={s.policy}>
    <summary>Service networks · {queue.zones.length} configured</summary>
    {queue.zones.map(z=><p key={z.vlan}>{description(z)}</p>)}
    {!link?<p>Ask the appliance engineer to delegate a dedicated service uplink and address pool.</p>:
    <form onChange={()=>preview(undefined)} onSubmit={e=>{
      e.preventDefault();
      const data=new FormData(e.currentTarget);
      if(!review)preview({address:String(data.get("address")),vlan:Number(data.get("tag")),parent:link.parent});
      else {onSubmit({action:"provision",...review});preview(undefined)}
    }}>
      <p>Create a dedicated macvlan network. Existing networks and gateway rules stay unchanged.</p>
      <fieldset disabled={busy}>
        <label>Dedicated uplink<select value={index} onChange={e=>choose(Number(e.target.value))}>
          {queue.uplinks.map((u,i)=><option key={i} value={i}>{u.parent} → {u.trunk} · {u.pool}</option>)}</select></label>
        <label>VLAN ID ({link.first}–{link.last})<input type="number" name="tag" required min={link.first} max={link.last}/></label>
        <label>Reserved container IP / prefix<input name="address" required placeholder="172.22.5.12/24" maxLength={18} pattern="[0-9.]+/[0-9]{1,2}"/></label>
      </fieldset>
      <p>The first usable address is the gateway. Reserve the container address outside DHCP pools.</p>
      {review&&<p role="status">Create hotel-net-vlan{review.vlan} on {review.parent}.{review.vlan} with {review.address}. Review and apply routing separately in Network.</p>}
      <footer><button disabled={busy} className={s.apply}>{review?"Confirm network":"Review network"}</button></footer>
    </form>}
  </details>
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
    let timer:ReturnType<typeof setTimeout>;
    async function load(){
      try{
        const data=await api<Queue>(token!,images,{signal:controller.signal});
        if(controller.signal.aborted)return;
        update(data);
        timer=setTimeout(load,data.monitored.some(r=>["queued","scanning","pending"].includes(r.state))?4000:30000);
      }catch{
        if(controller.signal.aborted)return;
        update(undefined);
        timer=setTimeout(load,30000);
      }
    }
    void load();
    return ()=>{controller.abort();clearTimeout(timer)};
  },[token,version,busy]);
  async function submit(body:object,archive?:File,signature?:File){
    if(!token||busy)return;
    lock(true);warn("");tell("");report(0);
    try{
      if(signature){
        if(signature.size>1024||signature.size<32)throw Error("Choose a detached binary signature up to 1 KiB.");
        body={...body,signature:await read(signature)};
      }
      const {id}=await api<{id:string}>(token,images,{method:"POST",body});
      if(archive){
        let offset=0;
        while(offset<archive.size){
          const part=archive.slice(offset,offset+524288);
          const result=await api<{offset:number}>(token,images,{method:"PUT",body:{id,offset,data:await read(part)}});
          if(result.offset!==offset+part.size)throw Error("Upload interrupted. Discard the incomplete request before retrying.");
          offset=result.offset;report(offset/archive.size);
        }
        tell("Verifying publisher signature and scanning packages…");
        const {passed}=await api<{passed:boolean}>(token,images,{method:"POST",body:{id,action:"finish"}});
        show(false);select("");edit([]);tell(!passed?"Approval blocked. Review the findings below.":"Uploaded. A different administrator must approve this image.");
      }else tell("action" in body&&body.action==="retire"?"Blocked template archived.":"image" in body?"Scan requested. Results refresh automatically.":"parent" in body?"Service VLAN provisioned. Select it during import.":"sha256" in body?"Template approved. Create a stopped container when ready.":"Request discarded.");
      refresh();
    }catch(e){tell("");warn((e as Error).message)}finally{lock(false);report(0)}
  }
  function change(i:number,patch:Partial<ServiceRule>){
    edit(rules.map((r,j)=>j===i?{...r,...patch}:r));
  }
  return <div className={s.editor}>
    <footer><ShieldCheck size={22}/><h2>Image approval {queue&&"· "+queue.pending.length+" pending"}</h2>
      <button type="button" disabled={busy||!queue?.database||!Object.keys(queue.publishers).length} onClick={()=>show(!open)}><Upload size={16}/>{open?"Close import":"Import image"}</button></footer>
    {!queue&&<p role="status">Image review needs a connected workload manager with import support. Refresh to retry.</p>}
    {queue&&<>
      <p>Trivy · {queue.database?"Database updated "+new Date(queue.database*1000).toLocaleString():"Database missing or stale. Refresh the offline feed."} · {Object.keys(queue.publishers).length} trusted publishers</p>
      {!Object.keys(queue.publishers).length&&<p>Install the publisher public key on the appliance before importing.</p>}
      <ServiceNetworks queue={queue} busy={busy} onSubmit={submit}/>
    </>}
    {open&&queue&&<form onSubmit={e=>{
      e.preventDefault();
      const data=new FormData(e.currentTarget),file=data.get("file") as File;
      if(!file.size||file.size>536870912){warn("Choose a non-empty archive up to 512 MiB.");return}
      void submit({action:"begin",name:data.get("name"),size:file.size,uid:Number(data.get("uid")),cpu:Number(data.get("cpu")),
        memory:Number(data.get("memory")),vlan:vlan?Number(vlan):null,rules ,publisher:data.get("publisher")},file,data.get("signature") as File);
    }}>
      <p>One Linux image from docker save · uncompressed .tar up to 512 MiB · temporary storage. Use the publisher’s detached SHA-256 signature for this exact archive. High, critical, unknown severity and unsupported OS findings block approval.</p>
      <fieldset disabled={busy}>
        <label>Image archive<input name="file" type="file" accept=".tar" required/></label>
        <label>Trusted publisher<select name="publisher" required>{Object.keys(queue.publishers).map(name=><option key={name}>{name}</option>)}</select></label>
        <label>Detached signature<input name="signature" type="file" required/></label>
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
    {queue&&<ImageMonitor queue={queue} busy={busy} retire={(image,name)=>submit({action:"retire",image,name})} rescan={image=>submit({action:"rescan",image})}/>}
    {queue?.pending.map(t=><form className={s.policy} key={t.id} onSubmit={e=>{
      e.preventDefault();
      if(t.scan?.passed&&t.sha256&&!t.mine)void submit({action:"approve",id:t.id,sha256:String(new FormData(e.currentTarget).get("digest")).trim().toLowerCase()});
    }}>
      <h2>{t.name} · {t.scan?.passed?"Awaiting approval":t.scan?"Blocked":"Unverified"}</h2>
      <p>Submitted by {t.submittedBy} · expires {new Date(t.expires*1000).toLocaleString()}</p>
      <p>{t.size.toLocaleString()} bytes · UID {t.uid} · {t.memory} MiB · {t.cpu} cores · {t.zone?description(t.zone):"Isolated"}</p>
      <Rules rules={t.rules}/>
      {t.sha256&&<p>Archive SHA-256 <code>{t.sha256}</code></p>}
      {t.scan&&<div>
        <p>Verified publisher · {t.publisher} · key SHA-256 <code>{t.keyHash}</code></p>
        <p>Trivy · {new Date(t.scan.scanned*1000).toLocaleString()} · {Object.entries(t.scan.counts).map(([k,n])=>k+" "+n).join(" · ")}</p>
        {t.scan.unsupported&&<p role="alert">Unsupported operating system</p>}
        {t.scan.findings.length>0&&<><strong>Blocking findings · ID, package, fixed version (first eight)</strong><ul>{t.scan.findings.map((v,i)=><li key={i}>{v}</li>)}</ul></>}
      </div>}
      {t.mine&&t.scan?.passed&&t.sha256&&<p>A different administrator must approve this request.</p>}
      {t.scan?.passed&&t.sha256&&!t.mine&&<label>SHA-256 from a trusted source<input name="digest" required pattern="[A-Fa-f0-9]{64}" autoComplete="off"/></label>}
      <footer><button type="button" disabled={busy} onClick={()=>{if(confirm("Discard this staged image?"))void submit({action:"reject",id:t.id})}}>Discard request</button>
      {t.scan?.passed&&t.sha256&&!t.mine&&<button className={s.apply} disabled={busy}>Approve template</button>}</footer>
    </form>)}
  </div>
}
