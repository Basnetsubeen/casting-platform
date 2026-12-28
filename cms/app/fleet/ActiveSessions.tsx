import { useEffect, useRef, useState } from "react";
import { Monitor, RefreshCw, ShieldCheck, LogOut, Smartphone } from "lucide-react";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { api } from "../lib/api";
import s from "./sessions.module.css";

type Session = {
  id:string; username:string; role:string; agent:string; address:string|null;
  current:boolean; created:string; lastSeen:string; expires:string;
};
type Result={sessions:Session[];next:string|null};
const time=(date:string)=>new Date(date).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});
function browser(agent:string){
  return /Edg\//.test(agent)?"Edge":/Firefox/.test(agent)?"Firefox":/Chrome/.test(agent)?"Chrome":
    /Safari/.test(agent)?"Safari":"Browser";
}

export function ActiveSessions(){
  const {token,user,signOut}=useCmsAuth();
  const admin=user?.role==="ADMINISTRATOR";
  const [data,setData]=useState<Result>(), [page,pages]=useState([""]), [q,search]=useState("");
  const [version,reload]=useState(0), [selected,select]=useState<Session>(), [busy,setBusy]=useState(false);
  const [error,fail]=useState(""), [message,say]=useState("");
  const confirm=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(selected){confirm.current?.scrollIntoView({block:"center"});confirm.current?.focus({preventScroll:true});}
  },[selected]);
  useEffect(()=>{
    if(!token)return;
    const controller=new AbortController();
    const url="/api/fleet/sessions?"+new URLSearchParams({q,cursor:page[page.length-1]});
    const load=()=>api<Result>(token,url,{signal:controller.signal}).then(result=>{
      if(!controller.signal.aborted){setData(result);fail("");}
    }).catch(e=>{if(!controller.signal.aborted)fail(e.message);});
    const wait=setTimeout(load,200), poll=setInterval(load,30000);
    return ()=>{controller.abort();clearTimeout(wait);clearInterval(poll);};
  },[token,page,q,version]);
  async function end(row:Session){
    if(busy || !token)return;
    if(row.current){ signOut();return; }
    setBusy(true);
    try{
      await api(token,"/api/fleet/sessions/"+row.id,{method:"DELETE"});
      say("Session ended for "+row.username+".");
      select(undefined);reload(n=>n+1);
    }catch(e){fail((e as Error).message);}
    finally{setBusy(false);}
  }
  return <section className={s.main}>
    <header className="cx-head fl-flex"><div><h1>Active sessions</h1>
      <p>{admin?"Review staff access across Fleet.":"Review your signed-in devices."} Updates every 30 seconds.</p></div>
      <button className="fl-btn" onClick={()=>reload(n=>n+1)}><RefreshCw size={16}/> Refresh</button>
    </header>
    <div className={s.banner}><ShieldCheck size={22}/><strong>Multi-factor authentication</strong>
      <span>5-minute access tokens</span><span>12-hour session limit</span></div>
    {admin&&<input className="input" type="search" aria-label="Search sessions by username" placeholder="Search by username" maxLength={80} value={q}
      onChange={e=>{search(e.target.value);pages([""]);setData(undefined);select(undefined);say("");}}/>}
    {error&&<p role="alert" className="fl-warning">{error}</p>}
    {message&&<p role="status">{message}</p>}
    {selected&&<div ref={confirm} tabIndex={-1} className={s.confirm} role="group" aria-label="Confirm sign-out">
      <strong>End {selected.current?"your current session":"the session for "+selected.username}?</strong>
      <p>{browser(selected.agent)} · {selected.address||"Local network"} · Started {time(selected.created)}.
        This ends access to Fleet and linked controller visits.</p>
      <div className="fl-actions">
        <button className="fl-btn" disabled={busy} onClick={()=>select(undefined)}>Cancel</button>
        <button className="fl-btn fl-primary" disabled={busy} onClick={()=>void end(selected)}>Confirm sign-out</button>
      </div>
    </div>}
    {!data&&!error&&<p role="status">Loading sessions…</p>}
    {data&&!data.sessions.length&&<p>No active sessions on this page.</p>}
    {data?.sessions.map(row=>{
      const Icon=/Android|Mobile|iPad/.test(row.agent)?Smartphone:Monitor;
      return <article className={s.row} key={row.id}>
        <div className={s.identity}><Icon size={22}/><div><strong>{row.username}</strong>
          {row.current&&<b> This device</b>}<small>{row.role.replaceAll("_"," ").toLowerCase()}</small></div></div>
        <div><strong>{browser(row.agent)}</strong><small>{row.address||"Address unavailable"}</small></div>
        <div><small>Last verified</small>{time(row.lastSeen)}</div>
        <div><small>Expires</small>{time(row.expires)}</div>
        <button className="fl-btn" disabled={busy} onClick={()=>{select(row);say("");}}>
          <LogOut size={16}/> {row.current?"Sign out":"End session"}</button>
      </article>;
    })}
    {(page.length>1||data?.next)&&<div className="fl-actions">
      <button className="fl-btn" disabled={page.length===1} onClick={()=>pages(page.slice(0,-1))}>Previous</button>
      <button className="fl-btn" disabled={!data?.next} onClick={()=>data?.next&&pages([...page,data.next])}>Next</button>
    </div>}
  </section>;
}
