import { useEffect, useState } from "react";
import { FlaskConical, RefreshCw, GitPullRequest, ShieldCheck, ScanLine } from "lucide-react";
import { api } from "../lib/api";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import s from "./improvements.module.css";

const states={review:"Awaiting review",queued:"Waiting for lab",testing:"Testing",failed:"Lab failed",approved:"Approved",rejected:"Rejected",expired:"Expired",superseded:"Superseded"};
type Queue={rows:Proposal[];total:number;codeEnabled:boolean;
  coverage?:{eligible:number;simulated:number;workerAt:string|null;scanAt:string|null}};
function Monitoring({info}:{info:NonNullable<Queue["coverage"]>}){
  const recent=info.workerAt && Date.now()-Date.parse(info.workerAt)<300000;
  const time=(value:string|null)=>value?new Date(value).toLocaleTimeString():"Waiting";
  return <section className={s.monitor} aria-label="Code agent monitoring">
    <div><small>Live controllers eligible</small><strong>{info.eligible}</strong></div>
    <div><small>Simulated reports excluded</small><strong>{info.simulated}</strong></div>
    <div><small>Last hotel scan</small><strong>{time(info.scanAt)}</strong></div>
    <div><small>VM worker check-in</small><strong>{recent?time(info.workerAt):"No recent check-in"}</strong></div>
    <p>{info.eligible?"Proposals require recurring failures across at least two completed hours.":"Waiting for current controller reports with default recovery enabled."} Generated changes stay in review. Deployment is separate.</p>
  </section>;
}
type CodeReview={
  id:string; patch:string; rollback:string; plan:string[]; baseHash:string; sourceHash:string;
  receipts:{role:string;digest:string;success:number;calls:number}[];
};
type Trial={confirmed:number;actions:number;writes:number;reads:number};
type Drill={at:number;reportHash:string;cases:{mode:"fault"|"slow"|"healthy"|"offline";base:Trial;after:Trial;undo:Trial}[]};
function DrillResults({drill,room}:{drill:Drill;room:boolean}){
  const names={fault:room?"Brief bridge access":"Initial HTTP 503",slow:"12s response",healthy:"Healthy",offline:"Sustained outage"};
  return <section className={s.drill} aria-label="Service test results">
    <h3>Guest confirmations</h3>
    <p>16 attempts per scenario on isolated virtual appliances. The outage should have zero confirmations.</p>
    <table><thead><tr><th>Scenario</th><th>Before</th><th>Patch</th><th>Rollback</th></tr></thead>
      <tbody>{drill.cases.map(({mode,base,after,undo})=><tr key={mode}>
        <th scope="row">{names[mode]}</th><td>{base.confirmed}</td><td><strong>{after.confirmed}</strong></td><td>{undo.confirmed}</td>
      </tr>)}</tbody></table>
    <p>{room?"Slow responses required 32 reads instead of 16. Each command was sent once.":"Transient errors increased service requests from 24 to 32. Check upstream capacity before a pilot."}</p>
    <small>Simulated devices · Accelerated clock · {new Date(drill.at).toLocaleString()}</small>
    <details><summary>Request counts and evidence hash</summary>
      {drill.cases.map(c=><p key={c.mode}>{names[c.mode]} · Writes {c.base.writes} → {c.after.writes} → {c.undo.writes} · Reads {c.base.reads} → {c.after.reads} → {c.undo.reads}</p>)}
      <code>{drill.reportHash}</code></details>
  </section>;
}
type Proposal={
  id:string; profile:string; hotel:string; hotelId:string|null; label:string; created:string; state:keyof typeof states;
  setting:string; cause:string; change:string; measure:string; risk:string; valid:boolean;
  evidence:{code?:boolean;drillId?:string;hours:number;holds:number;completed:number;failed:number;timeouts:number;recovered:number};
  results:null|{drill?:Drill;before:number;after:number;callsBefore:number;callsAfter:number;model:string;check:string;digest:string;code?:CodeReview};
  reason?:string;reviewedBy?:string;
};
const root="/api/fleet/improvements";
function PatchDetails({code}:{code:CodeReview}){
  const download=(name:string,text:string)=>{
    const link=document.createElement("a");
    link.href=URL.createObjectURL(new Blob([text],{type:"text/plain"}));
    link.download=name;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),10000);
  };
  const rollback=code.receipts[2];
  return <section className={s.patch}>
    <h3>Generated TypeScript · Gemma 3</h3>
    <small>Review {code.id.slice(0,12)} · Source {code.baseHash.slice(0,12)} → {code.sourceHash.slice(0,12)}</small>
    <pre tabIndex={0} aria-label="Source patch">{code.patch}</pre>
    <div className={s.actions}>
      <button className="fl-btn" onClick={()=>download("candidate.patch",code.patch)}>Download patch</button>
      <button className="fl-btn" onClick={()=>download("rollback.patch",code.rollback)}>Download rollback</button>
    </div>
    <h3>Rollback plan and rehearsal</h3>
    <p>The inverse patch restored the original source and build. The replay returned to {rollback.success}/24 with {rollback.calls} service calls.</p>
    <ol>{code.plan.map(step=><li key={step}>{step}</li>)}</ol>
    <details><summary>Inverse patch and build hashes</summary>
      <pre tabIndex={0}>{code.rollback}</pre>
      <p>Review ID · {code.id}</p><p>Original source · {code.baseHash}</p><p>Patched source · {code.sourceHash}</p>
      {code.receipts.map(row=><p key={row.role}>{row.role} · {row.digest}</p>)}
    </details>
  </section>;
}
function Detail({row:r,admin,busy,run}:{row:Proposal;admin:boolean;busy:boolean;run:(url:string,body:object)=>void}){
  const [note,write]=useState(""),[checked,acknowledge]=useState(false);
  const e=r.evidence,lab=r.results;
  return <article className={s.detail}>
    <div className={s.top}><span>{r.hotel} · {r.label}</span><b>{states[r.state]}</b></div>
    {!r.hotelId&&<p className={s.lab}>Synthetic exercise · No hotel data or deployment</p>}
    {r.state==="superseded"&&<p role="status" className={s.lab}>{r.reason}</p>}
    {lab?.drill&&<DrillResults drill={lab.drill} room={r.profile==="early-room"}/>}
    <h3>Possible cause</h3><p>{r.cause}</p>
    <div className={s.counts}>{[[e.failed,"Failed"],[e.timeouts,"Timed out"],[e.recovered,"Recovered"],[e.holds,"Held retries"]].map(([n,t])=><div key={t}><strong>{n}</strong>{t}</div>)}</div>
    <small>{e.completed} completed journeys · {e.hours} hours measured in the last 24 · Held retries cover the last 15 minutes</small>
    <h3>Proposed change</h3><p>{r.change} {r.risk}</p>
    {!e.code&&<code>{r.setting}</code>}
    {lab?<><h3><FlaskConical size={18}/> Two-appliance comparison</h3>
      <p>{r.measure} · 24 synthetic trials</p>
      {[["Baseline",lab.before],["Candidate",lab.after]].map(([title,n])=><div className={s.bar} key={title}>
        <span>{title}</span><meter min={0} max={24} value={Number(n)} aria-label={String(title)}/><b>{n}/24</b></div>)}
      <p>Service calls changed from {lab.callsBefore} to {lab.callsAfter}. Recovery stayed off when disabled. One call passed under concurrent demand and one during a sustained fault.</p>
      <small>Controlled clock · Synthetic endpoints · Recovery module {lab.digest.slice(0,12)}</small>
      {lab.code&&<PatchDetails code={lab.code}/>}
      <h3>Next check · {lab.model==="rules"?"Rule-based":lab.model}</h3><p>{lab.check}</p>
    </>:<p className={s.lab}>{r.state==="queued"?"The local lab worker must collect this proposal.":r.state==="testing"?"Comparing two isolated appliances.":"No passing comparison. Check the worker and recovery module versions."}</p>}
    {r.state==="review"&&admin&&<section className={s.decision}>
      <h3><ShieldCheck size={18}/> Engineering decision</h3>
      <p>Approval records the review only. No code is merged or deployed.</p>
      {e.code&&<label className={s.ack}><input type="checkbox" checked={checked} onChange={event=>acknowledge(event.target.checked)}/>I reviewed this patch, its limits and the rollback plan.</label>}
      {!r.valid&&<p role="alert">This review is no longer current. Refresh and check the evidence and hotel access.</p>}
      <textarea aria-label="Engineering rationale" placeholder="Record your rationale and any rollout conditions" maxLength={500} value={note} onChange={e=>write(e.target.value)}/>
      <div className={s.actions}>{(["approved","rejected"] as const).map(d=><button key={d} type="button" disabled={busy||note.trim().length<8||(d==="approved"&&(!r.valid||(e.code&&(!checked||!lab?.code))))}
        className={"fl-btn"+(d==="approved"?" fl-primary":"")} onClick={()=>run("/"+r.id+"/decision",{decision:d,reason:note.trim(),patchId:lab?.code?.id,drillId:e.drillId})}>{d==="approved"?(e.code?"Approve patch":"Approve evidence"):"Reject proposal"}</button>)}</div>
    </section>}
    {r.reviewedBy&&<p className={s.lab}>{states[r.state]} by {r.reviewedBy} · {r.reason}</p>}
  </article>;
}
export function Improvements({admin}:{admin:boolean}) {
  const {token}=useCmsAuth();
  const [state,filter]=useState(""),[page,go]=useState(1),[revision,reload]=useState(0);
  const [list,set]=useState<Queue>(),[id,select]=useState("");
  const [busy,lock]=useState(false),[message,say]=useState(""),[error,fail]=useState("");
  useEffect(()=>{
    if(!token)return;
    const ac=new AbortController();
    const load=async()=>{
      try {
        const data=await api<Queue>(token,root+"?page="+page+(state?"&state="+state:""),{signal:ac.signal});
        if(ac.signal.aborted)return;
        set(data);fail("");
        select(last=>data.rows.some(r=>r.id===last)?last:data.rows[0]?.id??"");
      } catch {if(!ac.signal.aborted){set(undefined);fail("Could not load proposals. Check your access and refresh.");}}
    };
    void load();
    const timer=setInterval(load,15000);
    return ()=>{ac.abort();clearInterval(timer)};
  },[revision,token,page,state]);
  async function run(path:string,body:object){
    if(!token||busy)return;
    lock(true);say("");fail("");
    try{
      const res=await api<{added?:number;state?:string}>(token,root+path,{method:"POST",body});
      say(res.state?"Decision recorded. No hotel settings changed.":res.added?res.added+" proposals queued for testing.":"No new proposals. Duplicate tests are suppressed.");
      if(!res.state){go(1);filter("");select("");}
      reload(v=>v+1);
    }catch(e){fail((e as Error).message);}finally{lock(false);}
  }
  const row=list?.rows.find(r=>r.id===id);
  return <div className={s.page}>
    <header><div><small>ENGINEERING · READ-ONLY ANALYSIS</small><h1>Improvement lab</h1>
      <p>Fleet checks for recurring guest failures every ten minutes. Only tested proposals reach review.</p></div>
      <div className={s.actions}>{admin&&<>
        {list?.codeEnabled&&<button className="fl-btn" disabled={busy} onClick={()=>run("/scan",{lab:true,code:true})}>Test code generation</button>}
        <button className="fl-btn" disabled={busy} onClick={()=>run("/scan",{lab:true})}><FlaskConical size={17}/>Run lab exercise</button>
        <button className="fl-btn fl-primary" disabled={busy} onClick={()=>run("/scan",{lab:false})}><ScanLine size={17}/>Scan hotels</button></>}</div>
    </header>
    {list?.coverage&&<Monitoring info={list.coverage}/>}
    {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
    <div className={s.layout}><section className={s.queue}>
      <div className={s.top}><select aria-label="Proposal status" value={state} onChange={e=>{go(1);filter(e.target.value);select("");set(undefined);}}>
        <option value="">All proposals</option>{Object.entries(states).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
        <button className="fl-btn" aria-label="Refresh proposals" onClick={()=>reload(v=>v+1)}><RefreshCw size={16}/></button></div>
      {list?.rows.map(r=><button className={s.item} key={r.id} aria-pressed={r.id===id} onClick={()=>select(r.id)}>
        <b>{r.label} · {r.setting.includes("burst")?"Retry timing":"Verification"}</b><span>{r.hotel}</span>
        <small>{r.evidence.drillId?"VM results · ":r.evidence.code?"Code · ":""}{states[r.state]} · {new Date(r.created).toLocaleString()}</small></button>)}
      {!!list&&list.total>30&&<div className={s.top}><button className="fl-btn" disabled={page===1} onClick={()=>go(page-1)}>Previous</button>
        {page} / {Math.ceil(list.total/30)}<button className="fl-btn" disabled={page*30>=list.total} onClick={()=>go(page+1)}>Next</button></div>}
    </section>
    {row?<Detail key={row.id+(row.results?.code?.id??"")+(row.evidence.drillId??"")} row={row} admin={admin} busy={busy} run={run}/>:<section className={s.empty}><GitPullRequest size={32}/>
      <h2>{list?"No matching proposals":error?"Lab unavailable":"Checking the queue…"}</h2>
      <p>Live proposals need fresh controller readings and repeated failures across at least two hours. Simulated hotel traffic is excluded.</p></section>}</div>
  </div>;
}
