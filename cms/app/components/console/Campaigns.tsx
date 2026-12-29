"use client";

import {useState} from "react";
import {api} from "../../lib/api";
import {Panel} from "../gateway/kit";
import "./campaigns.css";
import {usePoll} from "./bits";

type Item = {
  id:string; updatedAt:string; delivery?:{screens:number;last:string|null}; title:string; message:string; priority:string; isActive:boolean;
  startDate:string|null; endDate:string|null; backgroundColor:string|null; textColor:string|null;
};
const blank = {
  title:"",message:"",priority:"NORMAL",startDate:"",endDate:"",backgroundColor:"#12324d",textColor:"#ffffff",
  frequency:"once",count:3,
};
const stamp = (s:string|null) => s ? new Date(s).toISOString().slice(0,16).replace("T"," ") : "";
const iso = (s:string) => s && /^\d{4}-/.test(s) && Number.isFinite(Date.parse(s+"Z")) ? new Date(s+"Z").toISOString() : null;
function state(a:Item, at:string) {
  if (!a.isActive) return "Paused";
  if (a.endDate && a.endDate <= at) return "Ended";
  return a.startDate && a.startDate > at ? "Scheduled" : "Live";
}
export function Announcements({token}:{token:string}) {
  const [version,reload] = useState(0);
  const data = usePoll<{at:string;announcements:Item[]}>("/api/admin/announcements?v="+version,15000);
  const [draft,change] = useState(blank), [editing,edit] = useState<Item|null>(null);
  const [busy,wait] = useState(false), [notice,say] = useState(""), [error,warn] = useState("");
  const [filter,select] = useState("All"), [search,find] = useState(""), [limit,more] = useState(15);
  const set = (v:Partial<typeof blank>) => change({...draft,...v});
  const repeating = draft.frequency!=="once";
  const step = draft.frequency==="daily" ? 86400000 : 604800000;
  const start = iso(draft.startDate), end = iso(draft.endDate);
  const duration = start && end ? Date.parse(end)-Date.parse(start) : 0;
  const invalid = (draft.startDate && !start) || (draft.endDate && !end) ? "Use a four-digit year." :
    repeating && (!start || !end) ? "Choose a start and end for repeats." :
    start && end && duration<=0 ? "End must be after start." :
    repeating && duration>step ? "Shorten the message window so repeats do not overlap." :
    end && data && end<=data.at ? "Choose an end time in the future." :
    draft.textColor===draft.backgroundColor ? "Choose different colours for the message and background." : "";
  const reset = () => {edit(null); change(blank); warn("")};
  const run = async (url:string,method:string,body:unknown,success:string,clear=false) => {
    if (busy) return;
    wait(true); warn(""); say("");
    try {
      await api(token,url,{method,body});
      if (clear) reset();
      say(success);
    } catch(e) {warn(e instanceof Error ? e.message : "Could not save this message. Check the schedule before retrying.")}
    finally {wait(false);reload(n=>n+1)}
  };
  const rows = (data?.announcements??[]).filter(a=>(filter==="All" || state(a,data!.at)===filter)
    && (a.title+" "+a.message).toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a,b)=>(a.startDate??"").localeCompare(b.startDate??""));
  return <>
    <Panel title={editing?"Edit announcement":"Schedule a message"} note="Shown on TV home screens with announcements enabled and in the room tablet feed. All times are UTC. Connected screens refresh periodically.">
      <form id="announcement-form" className="cx-pad" onSubmit={e=>{
        e.preventDefault();
        if (invalid || busy) return;
        const {frequency,count,...rest}=draft;
        const body={...rest,title:rest.title.trim(),message:rest.message.trim(),startDate:start,endDate:end};
        if (editing) void run("/api/announcements/"+editing.id,"PUT",{...body,version:editing.updatedAt},"Changes saved.",true);
        else if (repeating) void run("/api/admin/announcement-series","POST",{...body,frequency,count},count+" messages scheduled. Each can be managed separately.",true);
        else void run("/api/announcements","POST",body,"Announcement saved.",true);
      }}>
        <div className="form-grid">
          <label className="field"><span>Title</span><input className="input" required maxLength={100} value={draft.title} onChange={e=>set({title:e.target.value})}/></label>
          <label className="field"><span>Importance</span><select className="input" value={draft.priority} onChange={e=>set({priority:e.target.value})}>
            {["Low","Normal","High","Urgent"].map(x=><option key={x} value={x.toUpperCase()}>{x}</option>)}
          </select></label>
          <label className="field span-2"><span>Message</span><textarea className="input" required maxLength={500} value={draft.message} onChange={e=>set({message:e.target.value})}/></label>
          <label className="field"><span>Starts (UTC) · blank for now</span><input className="input" type="datetime-local" required={repeating} value={draft.startDate} onChange={e=>set({startDate:e.target.value})}/></label>
          <label className="field"><span>Ends (UTC) · blank for no end</span><input className="input" type="datetime-local" required={repeating} value={draft.endDate} onChange={e=>set({endDate:e.target.value})}/></label>
          {!editing && <label className="field"><span>Repeat</span><select className="input" value={draft.frequency} onChange={e=>set({frequency:e.target.value})}>
            <option value="once">Once</option><option value="daily">Daily</option><option value="weekly">Weekly</option>
          </select></label>}
          {repeating && <label className="field"><span>Total messages</span><select className="input" value={draft.count} onChange={e=>set({count:Number(e.target.value)})}>
            {Array.from({length:11},(_,i)=><option key={i}>{i+2}</option>)}
          </select></label>}
          <div className="cx-buttons">
            <label className="field"><span>TV banner</span><input type="color" value={draft.backgroundColor} onChange={e=>set({backgroundColor:e.target.value})}/></label>
            <label className="field"><span>Text</span><input type="color" value={draft.textColor} onChange={e=>set({textColor:e.target.value})}/></label>
          </div>
        </div>
        {start && <p className="cx-hint">First start on this computer · {new Date(start).toLocaleString()} ({Intl.DateTimeFormat().resolvedOptions().timeZone})</p>}
        <p className="notice" style={{background:draft.backgroundColor,color:draft.textColor,overflowWrap:"anywhere"}}><strong>{draft.title||"TV preview"}</strong> {draft.message||"Your message appears here."}</p>
        {invalid && <p role="alert" className="notice">{invalid}</p>}
        {repeating && !invalid && <details><summary>Preview {draft.count} independent messages (UTC)</summary>
          <ol>{Array.from({length:draft.count},(_,i)=><li key={i}>{stamp(new Date(Date.parse(start!)+step*i).toISOString())} – {stamp(new Date(Date.parse(end!)+step*i).toISOString())}</li>)}</ol>
        </details>}
        <div className="cx-actions">
          {editing && <button type="button" className="btn" disabled={busy} onClick={reset}>Cancel edit</button>}
          {editing && !editing.isActive && <span>Saving keeps this message paused.</span>}
          <button className="btn btn-primary" disabled={busy || !!invalid || !draft.title.trim() || !draft.message.trim()}>{editing?"Save changes":repeating?"Schedule "+draft.count+" messages":start?"Schedule message":"Publish now"}</button>
        </div>
      </form>
    </Panel>
    {error && <p role="alert" className="notice notice-error">{error}</p>}
    {notice && <p role="status" className="notice">{notice}</p>}
    <Panel title="Announcement calendar" note="Live means available for display. Counts include enrolled TVs reporting this version on screen. They do not measure guest views.">
      <div className="cx-tools">
        <input className="input" type="search" aria-label="Search announcements" placeholder="Search title or message" value={search} onChange={e=>find(e.target.value)}/>
        <select className="input" aria-label="Announcement status" value={filter} onChange={e=>select(e.target.value)}>{["All","Live","Scheduled","Paused","Ended"].map(x=><option key={x}>{x}</option>)}</select>
      </div>
      {!data ? <p className="notice" role="status">{data===null?"Calendar unavailable. Check your connection and permissions.":"Loading calendar…"}</p> :
      !rows.length ? <div className="empty">No matching announcements</div> :
      <ul className="campaign-list" aria-label="Announcement schedule">
        {rows.slice(0,limit).map(a=>{
          const url="/api/announcements/"+a.id, phase=state(a,data.at);
          return <li key={a.id}>
            <div className="campaign-message">
              <div className="cx-buttons">
                <span className={"status "+(phase==="Live"?"status-online":phase==="Paused"?"status-degraded":"")}>{phase}</span>
                <small>{a.priority}</small>
              </div>
              <strong>{a.title}</strong>
              <div>{a.message}</div>
              <div className="cx-hint">{!a.delivery?"Delivery unavailable":a.delivery.screens ?
                a.delivery.screens+" TV"+(a.delivery.screens===1?"":"s")+" confirmed · Last "+stamp(a.delivery.last)+" UTC" : "No TV confirmations for this version"}</div>
            </div>
            <div className="campaign-time">
              <small>Display window · UTC</small>
              <div>{a.startDate?"From "+stamp(a.startDate):"Immediate"}</div>
              <div>{a.endDate?"Until "+stamp(a.endDate):"No end"}</div>
            </div>
            <div className="cx-buttons">
              <button className="btn btn-sm" disabled={busy||!!editing} onClick={()=>{
                edit(a); say(""); warn("");
                change({...blank,title:a.title,message:a.message,priority:a.priority,startDate:stamp(a.startDate).replace(" ","T"),endDate:stamp(a.endDate).replace(" ","T"),
                  backgroundColor:a.backgroundColor??blank.backgroundColor,textColor:a.textColor??blank.textColor});
                document.getElementById("announcement-form")?.scrollIntoView({block:"center"});
              }}>Edit</button>
              {(!a.endDate || a.endDate>data.at) && <button className="btn btn-sm" disabled={busy||!!editing} onClick={()=>void run(url,"PUT",{isActive:!a.isActive,version:a.updatedAt},a.isActive?"Message paused.":"Message resumed.")}>{a.isActive?"Pause":"Resume"}</button>}
              <button className="btn btn-sm" disabled={busy||!!editing} onClick={()=>{if(window.confirm("Delete “"+a.title+"” for this occurrence?")) void run(url+"?version="+encodeURIComponent(a.updatedAt),"DELETE",undefined,"Message removed.")}}>Delete</button>
            </div>
          </li>;
        })}
      </ul>}
      {rows.length>limit && <button className="btn" onClick={()=>more(limit+20)}>Show more</button>}
    </Panel>
  </>;
}
