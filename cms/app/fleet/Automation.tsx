import { useEffect, useState, type FormEvent } from "react";
import { BellRing, ArrowRight, SlidersHorizontal, ShieldCheck, RefreshCw } from "lucide-react";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { api } from "../lib/api";
import { HotelGuestSettings } from "./HotelGuestSettings";
import { names } from "./Health";
import "./automation.css";

const endpoint = "/api/fleet/automation";
const actions = {
  feeds: "Restore saved TV and radio probe targets",
  "iptv-probe": "Resend targets to the signal probe",
  "iptv-hls": "Retry one failed stream with an active viewer",
  "portal-service": "Resync guest Wi-Fi sessions",
};
type Settings = {
  enabled:boolean; threshold:number; urgent:number; delay:number; limit:number; cooldown:number;
  email:string; services:string[];
};
type Draft = {version:number;settings:Settings};
type Incident = {
  id:string; hotelId:string; name:string; service:string; reason:string; status:string; simulated:boolean;
  opened:string; escalated:string|null; closed:string|null; ackBy:string|null; attempts:number; score:number;
};
type Response = Draft & {actor:string;mailReady:boolean;open:number;urgent:number;reporting:number;total:number;rows:Incident[]};
const when = (t:string) => new Date(t).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});
const message = (e:unknown) => e instanceof Error ? e.message : "Check the fleet service.";
const fields = [
  ["threshold","Open at score ≤",0,100], ["urgent","Urgent at score ≤",0,100],
  ["delay","Escalate after (min)",1,1440], ["limit","Attempts per incident",1,3],
  ["cooldown","Retry interval (min)",5,1440],
] as const;

export function Automation({active,open,showHotel}:{active:boolean;open:()=>void;showHotel:(id:string)=>void}) {
  const {token} = useCmsAuth();
  const [editing,configure] = useState<string|null>(null);
  useEffect(()=>{if(!active) configure(null);},[active]);
  const [view,filter] = useState("open"), [page,go] = useState(1), [key,reload] = useState(0);
  const [result,set] = useState<{data:Response;query:string;at:Date}>();
  const [draft,edit] = useState<Draft>(), [error,fail] = useState(""), [note,say] = useState("");
  const [busy,lock] = useState(false);
  const query = endpoint+"?view="+view+"&page="+page;
  const refresh = () => reload(v=>v+1);
  useEffect(()=>{
    if (!token) return;
    const controller = new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function read(){
      try {
        const data=await api<Response>(token!,query);
        if (controller.signal.aborted) return;
        if (!data.rows.length && page>1) {go(1);return;}
        set({data,query,at:new Date()});
        fail("");
      } catch(e) {
        if (!controller.signal.aborted) {set(undefined);fail(message(e));}
      } finally {
        if (!controller.signal.aborted) timer=setTimeout(read,active?15000:30000);
      }
    }
    void read();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[token,query,page,key,active]);
  const data=result?.data;
  if(!active) return data && (data.open>0 || !data.settings.enabled) ?
    <button className="fa-banner" onClick={open}><BellRing size={18}/>
      {!data.settings.enabled && "Automation paused · "}{data.open} open {data.open===1?"incident":"incidents"} · {data.urgent} urgent
      <span>Review alerts <ArrowRight size={16}/></span></button> : null;

  async function send(path:string,body:unknown,success:string){
    if(busy || !token) return;
    lock(true);say("");
    try {
      await api(token,endpoint+path,{method:"POST",body});
      if(!path) edit(undefined);
      say(success);
    } catch(e){say(message(e));}
    finally{lock(false);refresh();}
  }
  function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!draft || !data) return;
    const form=new FormData(event.currentTarget);
    const settings={...draft.settings,enabled:form.has("enabled"),email:String(form.get("email")??draft.settings.email),
      services:form.getAll("services").map(String)};
    for(const [k] of fields) settings[k]=Number(form.get(k));
    if(settings.urgent>settings.threshold){say("The urgent score cannot exceed the opening score.");return;}
    if(settings.enabled && settings.services.length && !confirm("Allow automatic repairs across all eligible hotels, including open incidents?")) return;
    void send("",{version:draft.version,settings},"Fleet rules saved.");
  }
  const settings=data?.settings;
  return <>
    {editing!==null && <HotelGuestSettings initial={editing} close={()=>configure(null)} onSave={refresh}/>}
    <section className="fa">
    <div className="fl-flex">
      <div><h1>Incident response</h1><p>Service forecasts, guest alerts and reporting gaps {result && " · Updated "+result.at.toLocaleTimeString()}</p></div>
      <div className="fl-actions">
        <button type="button" className="fl-btn" onClick={refresh} aria-label="Refresh incidents"><RefreshCw size={16}/></button>
        <button className="fl-btn fl-primary" disabled={!data || !!draft || busy}
          onClick={()=>{if(data)edit({version:data.version,settings:data.settings});say("");}}>
          <SlidersHorizontal size={16}/> Configure rules</button>
      </div>
    </div>
    {error && <p role="alert">{error}</p>}
    {settings && data && <div className="fa-mode"><ShieldCheck size={18}/>
      {settings.enabled ? settings.services.length ? "Recovery enabled for "+settings.services.length+(settings.services.length===1?" service":" services") : "Alerts only" : "Automation paused"}
      <span>Rule v{data.version} · {data.actor}</span>
      <span>{settings.enabled && (view==="reporting" ? "Reporting gaps · Alerts only" : "Forecast score ≤ "+settings.threshold+" · Escalate at ≤ "+settings.urgent+" or after "+settings.delay+" min")}</span>
    </div>}
    {draft && <form className="fl-panel" onSubmit={save}>
      <div className="fl-flex"><h2>Fleet rules</h2>
        <label><input type="checkbox" name="enabled" defaultChecked={draft.settings.enabled}/> Enable automation</label>
      </div>
      <p>A forecast opens one incident per hotel and service. A failed check or repair escalates it immediately.</p>
      <div className="fa-fields">{fields.map(([k,title,min,max])=>
        <label key={k}>{title}<input name={k} type="number" required min={min} max={max} defaultValue={draft.settings[k]}/></label>)}</div>
      <h3>Automatic recovery</h3>
      <p>Guest experience uses hotel thresholds and routing under History & trends → Alerts & reports. Only selected services can run repairs. Each hotel must also allow recovery. All other predictions receive alerts only.</p>
      <div className="fa-options">{Object.entries(actions).map(([id,label])=>
        <label key={id}><input name="services" type="checkbox" value={id} defaultChecked={draft.settings.services.includes(id)}/>{label}</label>)}</div>
      <div className="fa-mail"><label>Email delivery
        <select name="email" defaultValue={draft.settings.email}>
          <option value="off">Dashboard only</option>
          <option disabled={!data?.mailReady} value="urgent">Urgent only</option>
          <option disabled={!data?.mailReady} value="all">Opening and escalation</option>
        </select></label>
        {!data?.mailReady && <span>Configure SMTP and both recipient lists on the fleet server to enable email.</span>}
      </div>
      {data && data.version!==draft.version && <p role="alert">Rules changed elsewhere. Cancel to load the new version.</p>}
      <div className="fl-actions">
        <button className="fl-btn fl-primary" disabled={busy || draft.version!==data?.version}>Save fleet rules</button>
        <button type="button" className="fl-btn" disabled={busy} onClick={()=>{edit(undefined);say("");}}>Cancel</button>
      </div>
    </form>}
    <div role="status">{note}</div>
    <div className="fl-panel">
      <div className="fa-tabs">{["open","urgent","reporting","closed"].map((v,n)=>
        <button key={v} aria-pressed={view===v} onClick={()=>{filter(v);go(1);say("");}}>
          {["Open","Urgent","Reporting gaps","History"][n]} {[data?.open,data?.urgent,data?.reporting,""][n]}</button>)}</div>
      {view==="reporting" && <div className="fa-reporting">
        <p>Check site connectivity and the reporting service. Two fresh reports confirm recovery.</p>
        <button type="button" className="fl-btn" onClick={()=>configure("")}>Hotel alert settings</button>
      </div>}
      {result?.query!==query ? <p>{error?"Incident data unavailable.":"Checking incidents…"}</p> :
        !data?.total ? <p>{view==="reporting"?"No open reporting gaps.":"No incidents in this view."}</p> :
        data.rows.map(i=><article key={i.id}>
          <div><b className="fa-tag" data-urgent={!!i.escalated && !i.closed && !i.ackBy}>
            {i.closed?"Closed":i.ackBy?"Acknowledged":i.escalated?"Urgent":"Open"}</b>
            <small>{i.simulated?"Simulation · ":""}{i.service==="fleet-reporting"?"No score":"Score "+i.score+"/100"}</small></div>
          <div><button className="fl-name" onClick={()=>showHotel(i.hotelId)}>{i.name} <ArrowRight size={15}/></button>
            <small>{names(i.service)} · {i.reason}</small>
            {!i.closed && (i.service==="fleet-reporting" || i.service.startsWith("guest-")) &&
              <button type="button" className="fl-link" aria-label={"Alert settings for "+i.name} onClick={()=>configure(i.hotelId)}>Alert settings</button>}</div>
          <div><strong>{i.status}</strong><small>{i.service==="fleet-reporting"?"Alert only":i.attempts+" repair "+(i.attempts===1?"attempt":"attempts")} {i.ackBy && " · Seen by "+i.ackBy}</small></div>
          <div><small>Opened {when(i.opened)}</small>
            {i.escalated && <small>Urgent {when(i.escalated)}</small>}{i.closed && <small>Closed {when(i.closed)}</small>}</div>
          {!i.closed && !i.ackBy && <button className="fl-btn" disabled={busy} onClick={()=>{
            if(confirm("Take ownership of "+names(i.service)+" at "+i.name+"? This stops new escalations and repairs for this incident. Work already underway may finish."))
              void send("/"+i.id+"/ack",{urgent:!!i.escalated},"Incident acknowledged.");
          }}>Acknowledge</button>}
        </article>)}
      {data && data.total>25 && <div className="fl-actions">
        <button className="fl-btn" disabled={page===1} onClick={()=>go(page-1)}>Previous</button>
        Page {page} of {Math.ceil(data.total/25)}
        <button className="fl-btn" disabled={page*25>=data.total} onClick={()=>go(page+1)}>Next</button></div>}
    </div>
  </section></>;
}
