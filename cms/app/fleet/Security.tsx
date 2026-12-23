import { useEffect, useState } from "react";
import { ShieldCheck, ArrowRight, RefreshCw } from "lucide-react";
import type { Client } from "./Dashboard";
import "./security.css";

type Site = {
  id: string; name: string; region: string; simulated: boolean;
  sample: { at:number; login:number|null; denied:number|null; ssh:number|null; firewall:string; blocked?:number|null; changed?:number|null; suspicious?:number|null } | null;
  findings: {title:string;severity:string}[];
  partial:boolean; critical:boolean; faults:{id:string;state:string}[]; steps:string[];
};
type Result = { rows:Site[]; total:number; review:number; missing:number; matched:number; local:boolean };
type Advice = { source:string; steps:{key:string; text:string}[] };
const sources:Record<string,string> = {
  local:"Prioritized by local Gemma", rules:"Standard checklist", busy:"Local model busy · Standard checklist",
  unavailable:"Model unavailable · Standard checklist", policy:"Priority set by safety rules",
};

function Review({ site, call, local, open }: { site:Site; call:Client; local:boolean; open:()=>void }) {
  const [advice, setAdvice] = useState<Advice>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const sample = site.sample;
  async function review() {
    setBusy(true);
    setError(false);
    try {
      setAdvice(await call("/"+site.id+"/triage",{}) as unknown as Advice);
    } catch {
      setError(true);
    } finally { setBusy(false); }
  }
  return <article className="fl-panel sg-site">
    <div className="fl-flex">
      <div><small>{site.region} · {site.id}{site.simulated && " · Simulation"}</small><h2>{site.name}</h2></div>
      <button className="fl-btn" onClick={open}>Open hotel <ArrowRight size={16}/></button>
    </div>
    <div className="sg-readings">
      {Object.entries({"Failed sign-ins":sample?.login,"Denied actions":sample?.denied,"SSH failures":sample?.ssh,
        "Devices blocked":sample?.blocked,"Changed system files":sample?.changed,"Suspicious programs":sample?.suspicious,
        "Firewall policy":sample?.firewall==="drop"?"Default drop":sample?.firewall==="changed"?"Changed":null})
        .map(([k,v])=><div key={k}>{k}<strong>{v??"Unknown"}</strong></div>)}
    </div>
    {site.findings.map(f=><p key={f.title} className="sg-attention"><b>{f.severity==="critical"?"Urgent":"Review"}</b> · {f.title}</p>)}
    {site.faults.length>0 && <p>Service issues · {site.faults.map(s=>s.id+" ("+s.state+")").join(", ")}</p>}
    <div className="fl-flex">
      <small>{site.partial?"Incomplete coverage":site.findings.length?"Review required":"No thresholds crossed"}
        {sample?" · Checked "+new Date(sample.at).toLocaleTimeString():" · No current security sample"}</small>
      {!!site.steps.length && !advice && <button disabled={busy} className="fl-btn fl-primary" onClick={review}>
        {busy?"Checking…":local?"Prioritize checks":"Show checklist"}</button>}
    </div>
    {error && <p role="alert">Review unavailable. Refresh the report and retry.</p>}
    {advice && <div className="sg-plan" role="status">
      <strong>{sources[advice.source]} · Advisory only</strong>
      <ol>{advice.steps.map(step=><li key={step.key}>{step.text}</li>)}</ol>
      {!advice.steps.length && <p>No outstanding checks.</p>}
      <button className="fl-btn" onClick={()=>setAdvice(undefined)}>Close checklist</button>
    </div>}
  </article>;
}

export function Security({call,showHotel}:{call:Client;showHotel:(id:string)=>void}) {
  const [filter,setFilter]=useState("all"), [q,search]=useState(""), [page,go]=useState(1);
  const [version,refresh]=useState(0);
  const [data,setData]=useState<Result>();
  const [error,fail]=useState(false);
  useEffect(()=>{
    const ac=new AbortController();
    let poll:ReturnType<typeof setTimeout>;
    async function load(){
      try {
        const query=new URLSearchParams({q,filter,page:String(page)});
        const next=await call("/portfolio/security?"+query,undefined,ac.signal);
        if(!ac.signal.aborted){setData(next as unknown as Result); fail(false);}
      } catch {
        if(!ac.signal.aborted){fail(true);setData(undefined);}
      }
      if (!ac.signal.aborted) poll=setTimeout(load,30000);
    }
    setData(undefined);
    const timer=setTimeout(load,200);
    return ()=>{ac.abort();clearTimeout(timer);clearTimeout(poll);};
  },[call,q,page,filter,version]);
  return <section className="sg">
    <div className="fl-flex">
      <h1><ShieldCheck size={28}/> Security review</h1>
      <button className="fl-btn" onClick={()=>refresh(v=>v+1)}><RefreshCw size={16}/> Refresh</button>
    </div>
    <p>Five-minute activity windows. A spike warrants investigation. It does not establish a breach.</p>
    <div className="fl-flex sg-bar">
      <div className="fl-actions">
        {[["all","Hotels",data?.total],["review","Review",data?.review],["missing","Incomplete",data?.missing]].map(([key,title,count])=>
          <button key={key} className="fl-btn" aria-pressed={key===filter} onClick={()=>{setFilter(String(key));go(1);}}>
            {title} · {count??"…"}</button>)}
      </div>
      <input type="search" aria-label="Search security reports" placeholder="Hotel name, ID or region" maxLength={100}
        value={q} onChange={e=>{search(e.target.value);go(1);}}/>
    </div>
    {error?<p role="alert">Security reports unavailable. Refresh to retry.</p>:!data?<p>Checking reports…</p>:<>
      <p>{data.local?"Local Gemma can prioritize approved checks on request. It receives counts and service states only.":"Operator checklists use predefined rules."} Reviews are logged and never change a site.</p>
      {!data.rows.length && <p>No matching hotels.</p>}
      {data.rows.map(site=><Review key={site.id+JSON.stringify([site.steps,site.faults,site.findings,site.partial])}
        site={site} local={data.local} call={call} open={()=>showHotel(site.id)} />)}
      {(page>1||data.matched>20) && <div className="fl-flex">
        <button className="fl-btn" disabled={page===1} onClick={()=>go(page-1)}>Previous</button>
        Page {page}
        <button className="fl-btn" disabled={page*20>=data.matched} onClick={()=>go(page+1)}>Next</button>
      </div>}
    </>}
  </section>;
}
