import { useEffect, useRef, useState } from "react";
import { Cable, MonitorCheck, ShieldCheck, SquareTerminal, X } from "lucide-react";
import { toggleCommandLine } from "../components/console/Dock";
import type { Client } from "./Dashboard";
import styles from "./gatewayAccess.module.css";

type Pair = { state: string; mac?: string; claimed?: string; expires?: string; issuedBy?:string };
type Presence = {state: string; at: number|null; active:number; visits?:{actor:string;opened:number;last:number}[]};
const labels:Record<string,string> = {
  available:"Controller available",disabled:"Remote access off",offline:"No recent support check-in",
  suspended:"Support suspended",expired:"License expired",revoked:"Reporting key revoked"
};
const time=(v:number|string)=>new Date(v).toLocaleString();

export function GatewayAccess({id,call,admin,waiting}:{id:string;call:Client;admin:boolean;waiting:boolean}) {
  const [status,setStatus]=useState<Presence>(), [pair,setPair]=useState<Pair>();
  const [open,setOpen]=useState(false);
  const [error,fail]=useState(""), [notice,say]=useState(""), [busy,lock]=useState(false);
  const [refresh,update]=useState(0), [mac,setMac]=useState(""), [secret,setSecret]=useState("");
  const [host,setHost]=useState(""),[remote,enable]=useState(false);
  const ref=useRef<HTMLDialogElement>(null);
  const base="/"+id;
  useEffect(()=>{
    const ac=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const [s,p]=await Promise.all([call(base+"/console-status",undefined,ac.signal),
          admin ? call(base+"/enrollment",undefined,ac.signal) : undefined]);
        if (!ac.signal.aborted) {
          setStatus(s as unknown as Presence);
          setPair(p as unknown as Pair);
          if (p && (p as unknown as Pair).state!=="pending") setSecret("");
        }
      } catch {
        if (!ac.signal.aborted) { setStatus(undefined); fail("Could not read the gateway connection. Retrying in 10 seconds."); }
      } finally {
        if (!ac.signal.aborted) timer=setTimeout(poll,10000);
      }
    }
    void poll();
    return ()=>{ac.abort();clearTimeout(timer);};
  },[base,call,admin,refresh]);
  const ready=status?.state==="available";
  async function submit(action:"issue"|"cancel"|"disconnect") {
    if (action==="disconnect" && !confirm("End every controller session for this hotel? Work already running may finish.")) return;
    lock(true);fail("");say("");
    try {
      if (action==="disconnect") {
        const r=await call(base+"/disconnect",{}) as unknown as {closed:number};
        say("Controller sessions ended · "+r.closed);
      } else {
        const {code,...info}=await call(base+"/enrollment",action==="issue"?{mac,replace:!waiting}:{cancel:true}) as unknown as Pair & {code?:string};
        setSecret(code ?? "");setPair(info);
        if (!code) ref.current?.close();
      }
      update(n=>n+1);
    } catch(e) {fail((e as Error).message);}
    finally {lock(false);}
  }
  const command=/^https:\/\/[a-z0-9.\-:\[\]]+$/.test(host) ?
    "sudo aurora "+(waiting?"install ":"restore ")+id+" --hub "+host+(remote?" --controller":"") : "";
  const title=waiting?"Connect gateway":"Replace gateway";
  const message=error && <p role="alert" className="fl-warning">{error}</p>;
  return <section className={"fl-panel "+styles.box} aria-label="Gateway connection">
    <div className="fl-flex">
      <div className={styles.title}>
        <span className={ready?styles.live:styles.icon}><MonitorCheck size={22}/></span>
        <div><strong>{status ? labels[status.state] : "Checking controller connection"}</strong>
          <div className={styles.note}>{status?.at ? "Support check-in · "+time(status.at) : "Remote control requires permission at the hotel."}
          {pair?.mac && <> · Port 1 <code>{pair.mac}</code> · {pair.state}</>}</div>
        </div>
      </div>
      <div className="fl-actions">
        {admin && <button className="fl-btn" onClick={()=>{
          setMac(waiting ? pair?.mac ?? "" : ""); fail(""); setHost(""); enable(false); setOpen(true); ref.current?.showModal();
        }}><Cable size={16}/>{title}</button>}
        {admin && ready && <button className="fl-btn" onClick={()=>toggleCommandLine(id)}><SquareTerminal size={16}/>Command line</button>}
        {ready && <a className="fl-btn fl-primary" href={"/fleet/open?hotel="+id} target="_blank" rel="opener">Open controller</a>}
        {admin && !!status?.active && <button className="fl-btn" disabled={busy} onClick={()=>void submit("disconnect")}>End sessions ({status.active})</button>}
      </div>
    </div>
    {status?.visits?.map((v,i)=><div key={i} className={styles.visit}><ShieldCheck size={16}/><b>{v.actor}</b>Connected {time(v.opened)} · Last active {time(v.last)}</div>)}
    {notice && <div role="status">{notice}</div>}
    {!open && message}
    <dialog className={"fl-dialog "+styles.dialog} ref={ref} onClose={()=>{setOpen(false);setSecret("");fail("");}} onCancel={e=>{if(busy)e.preventDefault();}}>
      <header className="fl-flex"><h2>{title}</h2>
        <button className="fl-btn" disabled={busy} aria-label="Close" onClick={()=>ref.current?.close()}><X size={16}/></button></header>
      <p>Hotel <b>{id}</b> · {waiting?"Pair the active appliance. Its standby inherits the site settings.":"For a new gateway, or one after a factory reset. It gets this hotel’s newest backup. The old gateway keeps reporting until the code is used, and then stops."}</p>
      {secret ? <>
        <strong>1 · Run at the onsite Aurora console</strong>
        <pre>{command}</pre>
        <strong>2 · Enter this code at the hidden prompt</strong>
        <pre>{secret}</pre>
        <p>Shown once · expires {pair?.expires && time(pair.expires)}. Keep this window private. {waiting?"After the backend restarts":"Have your company’s recovery key ready. After the gateway restarts"}, check for the first report here.</p>
      </> : <form onSubmit={e=>{e.preventDefault();void submit("issue");}}>
        <label>{waiting?"Port 1 MAC address":"Port 1 MAC address of the new gateway"}<input required placeholder="02:00:00:00:00:01" value={mac} onChange={e=>setMac(e.target.value)} maxLength={17}/></label>
        <label>Fleet reporting origin<input required type="url" placeholder="https://report.example.com" autoComplete="off" value={host} onChange={e=>setHost(e.target.value.trim().replace(/\/$/,""))}/></label>
        <p>Use the trusted HTTPS listener reachable from this hotel, without a path. The code expires in 15 minutes.</p>
        <label className={styles.consent}><input type="checkbox" checked={remote} onChange={e=>enable(e.target.checked)}/> Include remote actions and controller access with onsite approval</label>
        <button className="fl-btn fl-primary" disabled={!command||!mac||busy}>{pair?.state==="pending"?"Replace pairing code":"Issue pairing code"}</button>
      </form>}
      {pair?.state==="pending" && <button className="fl-btn" disabled={busy} onClick={()=>void submit("cancel")}>Cancel pairing</button>}
      {open && message}
    </dialog>
  </section>;
}
