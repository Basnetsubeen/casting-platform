"use client";
import Link from "next/link";
import { useState } from "react";
import { Cast, Tv, Wifi } from "lucide-react";
import { JourneyPanel, type JourneyReport } from "./JourneyPanel";
import css from "./guestHealth.module.css";

type Page={name:string;dependency:string;advice:string;stages:{name:string;issue?:string;failed:number;slow:number;refused:number;total:number;previous:number}[]};
type Sample={method:string;checkedAt:string;lossPct:number|null;jitterMs:number|null;picture:string;sound:string;faults:string[];confirmed:string[]};
type Channel={quality?:{primary:Sample|null;backup:Sample|null};qualitySwitch?:string;name:string;number:number;kind:string;primary:string;backup:string|null;success:number|null;previous:number|null;attempts:number;
  failed:number;fallback:number;issue:string|null;until:number|null;advice:string};
export type Diagnostics={journeys?:JourneyReport;pages:Page[];channels:Channel[]};
const rate=(n:number|null)=>n===null?"No reports":n+"%";
function fault(c:Channel) {
  for(const role of ["primary","backup"] as const) {
    const q=c.quality?.[role];
    if(q?.faults.length) return role+", "+(q.confirmed[0]??q.faults[0]);
  }
}
function Signal({channel,role}:{channel:Channel;role:"primary"|"backup"}) {
  const q=channel.quality?.[role];
  const label=role==="primary"?"Primary":"Backup";
  if(!q) return <div><b>{label}</b><p>No quality sample</p></div>;
  return <div data-warning={!!q.faults.length}>
    <b>{label}{channel.qualitySwitch===role?", Preferred":""}</b>
    <small>{new Date(q.checkedAt).toLocaleTimeString()}</small>
    <p>{q.method==="RTP"?"RTP loss":"Estimated TS loss"} {q.lossPct===null?"unavailable":q.lossPct+"%"}, Jitter {q.jitterMs===null?"unavailable":q.jitterMs+" ms"}</p>
    <p>{channel.kind==="TV"?"Video "+q.picture+", ":""}Audio {q.sound}</p>
    {q.faults.map(f=><strong key={f}>{q.confirmed.includes(f)?"Confirmed":"Suspected"}, {f}</strong>)}
  </div>;
}
const icons=[Cast,Wifi,Tv];
export function GuestDiagnostics({data,at}:{data:Diagnostics;at:number}){
  const [filter,setFilter]=useState("All");
  const [query,setQuery]=useState("");
  const low=(r:Channel)=>r.until!==null&&r.until<at+7200000;
  const flagged=(r:Channel)=>!!fault(r)||!!r.issue||r.primary!=="healthy"||!!r.backup&&r.backup!=="healthy"||low(r);
  const shown=data.channels.filter(c=>(filter==="All"||filter==="Review"&&flagged(c)||filter===c.kind)
    && (c.number+" "+c.name).toLowerCase().includes(query.toLowerCase().trim()));
  return <section className={css.diagnostics}>
    <h2>Guest experience</h2>
    <Link className="btn btn-sm" href="/rooms/troubleshoot">Troubleshoot a room ↗</Link>
    {data.journeys && <JourneyPanel report={data.journeys}/>}
    <h3>Request diagnostics</h3>
    <p>Last 15 minutes compared with the previous 15. Slow responses took at least two seconds.</p>
    <div className={css.cards}>{data.pages.map((page,i)=>{
      const Icon=icons[i]??Tv;
      const risk=page.stages.find(s=>s.issue)?.issue;
      const service=page.dependency;
      return <details key={page.name} data-risk={!!risk||service==="down"||service==="warning"}>
        <summary><Icon size={20}/>{page.name}<strong>{risk || (service==="down"?"Service offline":service==="warning"?"Service degraded":service==="unknown"?"Service unverified":page.stages.some(s=>s.total)?"No issue detected":"No recent requests")}</strong></summary>
        {page.stages.map(s=><div key={s.name}><b>{s.name}, {s.total} requests</b><p>{s.failed} failed, {s.slow} slow, {s.refused} refused</p>
          <small>{s.previous} requests in the prior window</small></div>)}
        <p>{page.advice}</p>
      </details>;
    })}</div>
    <h2>Channel quality</h2>
    <div className={css.tools}>
      <input aria-label="Find channel" placeholder="Channel name or number" type="search" value={query} onChange={e=>setQuery(e.target.value)}/>
      {["All","Review","TV","RADIO"].map(f=><button key={f} aria-pressed={f===filter} onClick={()=>setFilter(f)}>
        {f==="Review"?"Needs review, "+data.channels.filter(flagged).length:f==="RADIO"?"Radio":f}</button>)}
    </div>
    <div className={css.rows}>
      {!shown.length && <p>{data.channels.length?"No matching channels.":"No published channels."}</p>}
      {shown.map(c=><details key={c.number} data-risk={flagged(c)}>
        <summary><strong>{c.number}, {c.name}</strong><span>{c.kind}, {c.qualitySwitch ? c.qualitySwitch+' preferred' : fault(c) ? 'Check feed' : c.primary}</span>
          <span>{rate(c.success)}{c.success!==null?" started":""}</span>
          <b>{fault(c) || c.issue || (low(c)?"Guide running low":c.advice?"Check signal":"Details")}</b></summary>
        <div className={css.signals}><Signal channel={c} role="primary"/>{c.backup && <Signal channel={c} role="backup"/>}</div>
        <p>{c.attempts} playback attempts, {c.failed} failed, {c.fallback} failovers, Previous success {rate(c.previous)}</p>
        <p>Backup {c.backup??"not configured"}, {c.until===null?"No guide ID":c.until?"Guide ends "+new Date(c.until).toLocaleString():"No upcoming listings"}</p>
        {c.advice && <p>{c.advice}</p>}
        {low(c) && <p>Check guide mappings and refresh XMLTV before listings expire.</p>}
      </details>)}
    </div>
  </section>;
}
