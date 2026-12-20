"use client";
import { useEffect, useState, useRef } from "react";
import { CalendarClock, RefreshCw } from "lucide-react";
import { api } from "../../lib/api";
import styles from "../guestHealth.module.css";

type Settings = { source:string; minutes:number; enabled:boolean };
type Status = Settings & { siteFeed:boolean; running:boolean; next:number; last:number; success:number;
  error:string; failures:number; programmes:number; guideChannels:number };
const url="/api/admin/iptv/guide-sync";
const listings=(s:Status)=>s.programmes.toLocaleString()+" listing"+(s.programmes===1?"":"s")+
  " across "+s.guideChannels+" guide ID"+(s.guideChannels===1?"":"s");
const date=(value:number)=>value ? new Date(value).toLocaleString(undefined,{dateStyle:"short",timeStyle:"short"}) : "—";
export function GuideSync({token}:{token:string}) {
  const [saved,setSaved]=useState<Status>();
  const [draft,setDraft]=useState<Settings>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const version=useRef(0);
  const writing=useRef(false);
  useEffect(()=>{
    async function refresh(){
      if(document.hidden || writing.current)return;
      const request=++version.current;
      try {
        const s=await api<Status>(token,url);
        if(request!==version.current)return;
        setSaved(s);
        setDraft(d=>d??{source:s.source,enabled:s.enabled,minutes:s.minutes});
        setError("");
      }catch{if(request===version.current)setError("Cannot refresh guide status. Retrying automatically.")}
    }
    void refresh();
    const timer=setInterval(refresh,15000);
    document.addEventListener("visibilitychange",refresh);
    return ()=>{version.current++;clearInterval(timer);document.removeEventListener("visibilitychange",refresh)};
  },[token]);
  async function write(run:boolean){
    if(writing.current || !draft)return;
    writing.current=true;
    version.current++;
    setBusy(true);setError("");setNotice("");
    try {
      const s=await api<Status>(token,url+(run?"/run":""),run?{method:"POST"}:{method:"PUT",body:draft});
      setSaved(s);
      setDraft({source:s.source,minutes:s.minutes,enabled:s.enabled});
      setNotice(run ? (s.error?"":"Published "+listings(s)+".") :
        s.enabled?"Saved. Automatic refresh starts within a minute.":"Saved. Automatic refresh is off.");
    }catch(e){setError(e instanceof Error ? e.message:"Update failed. Check the feed.")}
    finally{writing.current=false;setBusy(false)}
  }
  const dirty=draft?.source!==saved?.source||draft?.enabled!==saved?.enabled||draft?.minutes!==saved?.minutes;
  return <div className={styles.sync}>
    <div className={styles.title}><CalendarClock size={21}/>Programme guide
      <b>{!saved?"Loading":saved.running?"Refreshing":saved.enabled?"Scheduled":"Manual"}</b></div>
    {saved && draft && <>
      <div className={styles.times}>
        <div>Last attempt<strong>{date(saved.last)}</strong></div>
        <div>Last successful sync<strong>{date(saved.success)}</strong></div>
        <div>Next automatic check<strong>{saved.enabled?date(saved.next):"Off"}</strong></div>
      </div>
      {saved.success>0 && <p>{listings(saved)} at last sync</p>}
      {saved.error && <p role="alert">{saved.error} Previous listings retained. {saved.enabled?"Retry scheduled.":""}</p>}
      <form onSubmit={e=>{e.preventDefault();void write(false)}}>
        {saved.siteFeed && <label><input type="checkbox" checked={draft.source==="@site"} disabled={busy}
          onChange={e=>setDraft({...draft,source:e.target.checked?"@site":""})}/> Use provisioned site feed</label>}
        <div className={styles.fields}>
          {draft.source!=="@site" && <label>Public XMLTV feed
            <input type="url" autoComplete="off" className="input" placeholder="https://provider.example/guide.xml.gz"
              value={draft.source} disabled={busy} maxLength={1024} onChange={e=>setDraft({...draft,source:e.target.value})}/>
          </label>}
          <label>Refresh interval
            <select className="input" value={draft.enabled?draft.minutes:0} disabled={busy}
              onChange={e=>setDraft({...draft,enabled:e.target.value!=="0",minutes:Number(e.target.value)||draft.minutes})}>
              <option value="0">Manual only</option>
              {[15,30,60,180,360,720,1440].map(n=><option key={n} value={n}>{n<60?n+" minutes":n===60?"Hourly":n===1440?"Daily":n/60+" hours"}</option>)}
            </select>
          </label>
          <button className="btn btn-primary" type="submit" disabled={!dirty||busy||(!draft.source&&draft.enabled)}>Save schedule</button>
          <button className="btn" type="button" disabled={dirty||busy||saved.running||!saved.source} onClick={()=>write(true)}><RefreshCw size={16}/>Sync now</button>
        </div>
      </form>
      <p>Match channel guide IDs first. Use a direct HTTPS feed without credentials or query parameters. XML or gzip, up to 8 MB expanded. Sync replaces the guide.</p>
    </>}
    {error && <p role="alert">{error}</p>}
    <span role="status">{busy?"Working…":notice}</span>
  </div>;
}
