import { useEffect, useState } from "react";
import { CalendarClock, ChevronRight, ShieldCheck } from "lucide-react";
import { api } from "../lib/api";
import s from "./adminCentre.module.css";
import c from "./imageSecurity.module.css";

const path = "/api/fleet/admin-centre/images";
const states = {
  all:"All hotels", attention:"Needs attention", clear:"Compliant", unknown:"Unverified",
  scheduled:"Scheduled", due:"In window", overdue:"Overdue", history:"Patch history",
};
type Image = {
  image:string; names:string[]; scanned:number|null; database:number|null; state:string;
  counts:Record<string,number>|null; findings:string[]; unsupported:boolean; blocked:boolean; passing:boolean;
};
type Job = {id:string;source:string;replacement:string;starts:string;ends:string;state:string;finished:string|null};
type Hotel = {
  id:string;name:string;region:string;brand:string|null;score:number|null;state:"clear"|"attention"|"unknown";
  held:boolean;scan:null|{reported:string;total:number;clear:number;critical:number;high:number};
  images:Image[];patches:Job[];
};
type Result = {totals:Record<string,number>;size:number;total:number;rows:Hotel[]};
type Prompt = {title:string;detail:string;submit:string;action:object};
type Ask = (p:Prompt)=>void;
const time = (v:string) => new Date(v).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});
const short = (digest:string) => digest.slice(7,19);
const stamp = (v:number|null) => v ? time(new Date(v*1000).toISOString()) : "Unavailable";

function Schedule({hotel,row,ask}:{hotel:Hotel;row:Image;ask:Ask}) {
  const targets=hotel.images.filter(r=>r.passing && r.names.some(n=>n.startsWith("template · ")));
  const [error,fail]=useState("");
  if(hotel.held) return <p>Remote support suspended. Review the hotel hold first.</p>;
  if(!targets.length) return <p>Import and approve a patched template in Controller → Services. A passing scan is required.</p>;
  return <form className={c.plan} onSubmit={e=>{
    e.preventDefault();
    const form=new FormData(e.currentTarget);
    const date=String(form.get("date"));
    const at=new Date(date);
    if(!Number.isFinite(+at)|| +at<=Date.now() || +at>Date.now()+90*86400000){
      fail("Choose a future window within 90 days."); return;
    }
    const replacement=String(form.get("replacement"));
    const minutes=Number(form.get("minutes"));
    fail("");
    ask({title:"Schedule a container patch",submit:"Request approval",
      detail:hotel.name+" · "+row.names.join(", ")+" · "+row.image+" → "+replacement+" · "+
        time(at.toISOString())+" ("+at.toISOString()+") · "+minutes+" minutes. The site team installs locally.",
      action:{kind:"patch",site:hotel.id,source:row.image,replacement,starts:at.toISOString(),minutes}});
  }}>
    <label>Approved replacement<select name="replacement" required defaultValue="">
      <option value="" disabled>Choose a template</option>
      {targets.map(r=><option key={r.image} value={r.image}>{r.names.join(", ")} · {short(r.image)}</option>)}
    </select></label>
    <label>Start · {Intl.DateTimeFormat().resolvedOptions().timeZone}
      <input required type="datetime-local" name="date"/></label>
    <label>Minutes<input type="number" required name="minutes" min={15} max={480} defaultValue={60}/></label>
    <button className={s.primary}><CalendarClock size={16}/>Plan patch</button>
    {error&&<p role="alert">{error}</p>}
  </form>;
}

function Order({job,refresh,token}:{job:Job;refresh:()=>void;token:string}) {
  const [busy,setBusy]=useState(false),[error,fail]=useState("");
  return <section className={c.order}>
    <div className={s.line}><b><CalendarClock size={16}/> {job.state.toUpperCase()}</b>
      <small>{time(job.starts)} – {time(job.ends)}</small></div>
    <code>{job.source} → {job.replacement}</code>
    {job.finished ? <small>Closed {time(job.finished)}</small> :
      <details><summary>Cancel window</summary>
        <form className={s.actions} onSubmit={async e=>{
          e.preventDefault();
          const note=String(new FormData(e.currentTarget).get("note")).trim();
          setBusy(true);
          try {
            await api(token,path+"/"+job.id+"/cancel",{method:"POST",body:{note}});
            refresh();
          } catch(e) {fail((e as Error).message);}
          finally {setBusy(false);}
        }}>
          <label>Cancellation reason<input required minLength={6} maxLength={240} name="note"/></label>
          <button disabled={busy}>Confirm cancellation</button>
          {error&&<p role="alert">{error}</p>}
        </form>
      </details>}
  </section>;
}

export function ImageSecurity({token,revision,ask}:{token:string;revision:number;ask:Ask}) {
  const [state,filter]=useState("all"),[q,search]=useState(""),[page,go]=useState(1);
  const [data,save]=useState<Result>(),[error,fail]=useState(""),[retry,reload]=useState(0);
  const refresh=()=>reload(n=>n+1);
  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function load(){
      try {
        const result=await api<Result>(token,path+"?"+new URLSearchParams({q,state,page:String(page)}),{signal:controller.signal});
        if(controller.signal.aborted)return;
        save(result); fail("");
      } catch(e) {
        if(controller.signal.aborted)return;
        fail((e as Error).message); save(undefined);
      }
      timer=setTimeout(load,30000);
    }
    timer=setTimeout(load,180);
    return ()=>{controller.abort();clearTimeout(timer);};
  },[token,q,state,page,revision,retry]);
  const t=data?.totals;
  function select(key:string){filter(key);go(1);}
  return <>
    <section className={c.hero}>
      <div><span><ShieldCheck size={18}/> Container security</span>
        <strong>{t?.images?Math.floor(100*t.passing/t.images)+"%":"—"}</strong>
        <p>{t?.passing??0} of {t?.images??0} reported image checks pass · {t?.unknown??0} hotels unverified</p>
      </div>
      <div className={c.metrics}>
        {([["critical","Critical","attention"],["high","High","attention"],["unclassified","Unclassified","attention"],
          ["scheduled","Scheduled","scheduled"],["due","In window","due"],["overdue","Overdue","overdue"]]).map(([key,label,target])=>
          <button key={key} onClick={()=>select(target)}><b>{t?.[key]??"—"}</b>{label}</button>)}
      </div>
    </section>
    <section className={s.card}>
      <div className={c.tools}>
        <label>Search hotels and reported findings<input type="search" placeholder="Hotel, brand, image, package or CVE" value={q} maxLength={100}
          onChange={e=>{search(e.target.value);go(1);}}/></label>
        <label>Show<select value={state} onChange={e=>select(e.target.value)}>
          {Object.entries(states).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select></label>
      </div>
      <small>Score counts passing images once per hotel. Missing reports and empty inventories stay unverified.
        Counts include repeat findings across hotels. Each image lists up to three blocking findings.</small>
      <small>Windows notify the hotel. Staff install locally, then rescan. Verification checks the image inventory and profile assignments.</small>
    </section>
    {error&&<p role="alert">{error} <button onClick={refresh}>Retry</button></p>}
    {!data&&!error&&<p>Reading image reports…</p>}
    {data&&<>
      <div className={s.line}><h2>{data.total} hotels · {states[state as keyof typeof states]}</h2>
        <div className={s.actions}><button disabled={page===1} onClick={()=>go(page-1)}>Previous</button>
          {page} / {Math.max(1,Math.ceil(data.total/data.size))}
          <button disabled={page*data.size>=data.total} onClick={()=>go(page+1)}>Next</button></div></div>
      {!data.rows.length&&<p>No matching hotels. <button onClick={()=>{search("");select("all");}}>Clear filters</button></p>}
      {data.rows.map(h=><details key={h.id} className={s.item}>
        <summary>
          <div><b>{h.name}</b> · {h.region} {h.brand}
            <div><small>{h.id} · {h.scan ? h.scan.total+" images · "+h.scan.critical+" critical · "+h.scan.high+" high · "+time(h.scan.reported) : "No live inventory"}</small></div>
          </div>
          <b className={c.badge} data-level={h.state}>{h.score===null?"Unverified":h.score+"% · "+states[h.state]}</b><ChevronRight size={16}/>
        </summary>
        <div>
          {h.patches.length>0&&<h3>Patch windows · open and recent</h3>}
          {h.patches.map(job=><Order key={job.id} job={job} refresh={refresh} token={token}/>)}
          {h.score===null&&<p className={s.warning}>No current score. Check the Controller connection, sharing, scan feed and approved images.</p>}
          {h.images.map(row=><article key={row.image} className={c.image}>
            <div className={s.line}><h3>{row.names.join(" / ")}</h3>
              <b>{row.blocked?"Blocked":row.passing?"Pass":row.state==="clear"?"Unverified":row.state}</b></div>
            <code>{row.image}</code>
            <small>Scan {stamp(row.scanned)} · Feed {stamp(row.database)} · {row.state}</small>
            {row.counts&&<div className={c.counts}>{Object.entries(row.counts).map(([k,v])=><span key={k}>{k} {v}</span>)}</div>}
            {row.unsupported&&<b>Unsupported operating system</b>}
            {row.findings.map((f,i)=><code key={i}>{f}</code>)}
            {row.blocked&&h.score!==null&&!h.patches.some(p=>!p.finished&&p.source===row.image)&&
              <Schedule hotel={h} row={row} ask={ask}/>}
          </article>)}
        </div>
      </details>)}
    </>}
  </>;
}
