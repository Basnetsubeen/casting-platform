"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Activity, ArrowUpRight, Cast, CheckCircle2, House, RefreshCw, ShieldAlert, Tv, Wifi } from "lucide-react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import s from "./care.module.css";

const areas = {wifi:"Wi-Fi",cast:"Casting",iptv:"IPTV",room:"Room devices"};
type Area = keyof typeof areas;
const icons = {wifi:Wifi,cast:Cast,iptv:Tv,room:House};
const milestones = {wifi:"Gateway acceptance",cast:"Discovery",launch:"App launch",iptv:"Player start",room:"Device state"};
const results = {pending:"Waiting",ok:"Confirmed",failed:"Failed",timeout:"Timed out",missing:"Unconfirmed"};
type Receipt = {path:keyof typeof milestones; result:keyof typeof results; at:number; ms:number; retried:boolean; slow:boolean};
type Finding = {id:Area; status:string; rank:number; cause:string; next:string; context:string; recovered:number; pending:number; at:number|null};
type Data = {at:number; sampled:number|null; stale:boolean; automatic:boolean; rooms:string[]; queue:{room:string; issues:Area[]; at:number}[];
  report:null|{room:string; paths:Finding[]; events:Receipt[]; total:number}};
const time = (at:number)=>new Date(at).toLocaleTimeString();
const tone = (rank:number)=>rank>=4?"bad":rank>=2?"warn":rank===1?"wait":"ok";

export default function GuestCare({token}:{token:string}) {
  const room=useSearchParams().get("room") ?? "";
  const router=useRouter();
  const {can}=useCmsAuth();
  const [query,setQuery]=useState(room);
  const [revision,refresh]=useState(0);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [data,setData]=useState<Data>();
  const [filter,choose]=useState<Area|"all">("all");
  const [validation,invalid]=useState("");
  useEffect(()=>{setQuery(room);choose("all");invalid("");},[room]);
  useEffect(()=>{
    const stop=new AbortController();
    let busy=false;
    async function load(){
      if (busy || document.hidden) return;
      busy=true; setLoading(true);
      const timeout=setTimeout(()=>stopRequest.abort(),18000);
      const stopRequest=new AbortController();
      const cancel=()=>stopRequest.abort();
      stop.signal.addEventListener("abort",cancel);
      try {
        const result=await api<Data>(token,"/api/ops/guest-care"+(room?"?room="+encodeURIComponent(room):""),{signal:stopRequest.signal,noCache:true});
        if(!stop.signal.aborted){setData(result);setError("");}
      } catch {
        if(!stop.signal.aborted){setData(undefined);setError("Couldn’t read this room. Check that it is active and the controller is connected.");}
      } finally {
        clearTimeout(timeout);stop.signal.removeEventListener("abort",cancel);
        busy=false;if(!stop.signal.aborted)setLoading(false);
      }
    }
    const visible=()=>{if(document.hidden) setData(undefined);else void load();};
    void load();
    const timer=setInterval(load,15000);
    document.addEventListener("visibilitychange",visible);
    return ()=>{stop.abort();clearInterval(timer);document.removeEventListener("visibilitychange",visible);};
  },[token,room,revision]);
  function open(number:string){
    const target=number.trim();
    if(!target){invalid("Enter a room number.");return;}
    invalid("");setError("");
    if(target===room)refresh(n=>n+1);
    else router.replace("/rooms/troubleshoot?room="+encodeURIComponent(target),{scroll:false});
  }
  const report=data?.report?.room===room?data.report:null;
  const priority=report?.paths.slice().sort((a,b)=>b.rank-a.rank)[0];
  const recovered=report?.paths.reduce((n,p)=>n+p.recovered,0);
  const history=report?.events.filter(e=>filter==="all" || e.path===filter || (filter==="cast" && e.path==="launch"));
  const roomArg="?room="+encodeURIComponent(room);
  const links={
    wifi:can("guests.manage")||can("network.manage")?"/gateway/activity":null,
    cast:can("devices.view")?"/casting/troubleshoot"+roomArg:null,
    iptv:can("devices.view")?"/iptv/troubleshoot"+roomArg:null,
    room:can("devices.view")?"/rooms/devices":null,
  };
  return <div className={s.care}>
    <section className={s.bar}>
      <form onSubmit={e=>{e.preventDefault();open(query);}}>
        <label htmlFor="care-room">Room number</label>
        <div><input id="care-room" list="care-options" autoComplete="off" maxLength={128} value={query} onChange={e=>{setQuery(e.target.value);invalid("");}} placeholder="Find an active room"/>
        <datalist id="care-options">{data?.rooms.map(r=><option key={r} value={r}/>)}</datalist>
        <button className="btn btn-primary">Diagnose</button></div>
      </form>
      <div className={s.meta}>
        {data && <span>{data.stale?"Site readings stale or missing":"Site checked "+time(data.sampled!)} · Recovery {data.automatic?"enabled":"paused"}</span>}
        <button className="btn btn-sm" disabled={loading} onClick={()=>refresh(v=>v+1)}><RefreshCw size={15}/>{loading?"Checking…":"Refresh"}</button>
      </div>
    </section>
    {validation && <p role="alert">{validation}</p>}
    {error && <div className={s.box} role="alert">{error} <Link href="/rooms/troubleshoot" className="btn btn-sm">All rooms <ArrowUpRight size={15}/></Link></div>}
    {data && <details open={!room} className={s.box}>
      <summary>Rooms with failed or timed-out operations ({data.queue.length})</summary>
      <p>Last 15 minutes · Latest result per service for each current stay. Anonymous activity is excluded.</p>
      <div className={s.row}>{data.queue.map(q=><button className="btn btn-sm" key={q.room} onClick={()=>open(q.room)}>Room {q.room} · {q.issues.map(i=>areas[i]).join(", ")} <ArrowUpRight size={15}/></button>)}</div>
      {!room && !data.queue.length && <div className={s.row}>{data.rooms.slice(0,8).map(r=><button key={r} className="btn" onClick={()=>open(r)}>Room {r} <ArrowUpRight size={16}/></button>)}{!data.rooms.length && "No active rooms"}</div>}
    </details>}
    {report && priority && <><section className={s.focus} aria-live="polite">
      <div><div className={s.kicker}><Activity size={18}/> Room {room} · {time(data!.at)}</div>
      <h2>{priority.rank>0 ? areas[priority.id]+" · "+priority.cause : report.paths.every(p=>p.status==="No evidence")?"No completed operations to assess":"No current failure in the observed operations"}</h2>
      <p>{priority.rank>0?priority.next:"Ask the guest to repeat the affected step, then check the timeline for confirmation."}</p></div>
      <div className={s.count}><CheckCircle2 size={20}/> <strong>{recovered}</strong> confirmed after retry</div>
    </section>
    <div className={s.grid}>{report.paths.map(p=>{
      const Icon=icons[p.id];
      return <section key={p.id} className={s.card} data-level={p.status==="No evidence"?"none":tone(p.rank)}>
        <header><Icon size={21}/><h3>{areas[p.id]}</h3><span>{p.status}</span></header>
        <strong>{p.cause}</strong><p>{p.context}</p>
        {p.rank>=2 && <p>{p.next}</p>}
        <footer><button className="btn btn-sm" aria-pressed={filter===p.id} aria-label={areas[p.id]+" timeline"} onClick={()=>choose(filter===p.id?"all":p.id)}>Timeline{p.pending?" · "+p.pending+" waiting":""}</button>
        {links[p.id] && <Link className="btn btn-sm" href={links[p.id]!}>{p.id==="wifi"?"Activity":p.id==="room"?"Devices":"Diagnostics"} <ArrowUpRight size={14}/></Link>}</footer>
      </section>;
    })}</div>
    <section className={s.box}>
      <div className={s.row}><h3>{filter==="all"?"Room":areas[filter]} timeline</h3>
      {filter!=="all" && <button className="btn btn-sm" onClick={()=>choose("all")}>Show all</button>}
      <Link href="/system/monitor" className="btn btn-sm">Service monitor <ArrowUpRight size={14}/></Link></div>
      <p>Current stay · Last 15 minutes{report.total>60?" · Latest 60 events":""} · Updated every 15 seconds</p>
      {!history?.length && <p>No matching events. Missing evidence cannot confirm a working service.</p>}
      {history?.map((e,i)=><div className={s.event} key={i}><time>{time(e.at)}</time><b>{areas[e.path==="launch"?"cast":e.path]}</b>
        <span>{milestones[e.path]}</span><strong>{results[e.result]}{e.retried?" · Retried":""}{e.slow?" · Slow":""}</strong><span>{e.ms>0?(e.ms/1000).toFixed(2)+" s":"—"}</span></div>)}
    </section>
    <aside><ShieldAlert size={17}/>Recovery follows the controller’s retry limits. It never replays guest commands or clears isolation blocks.</aside>
    </>}
  </div>;
}
