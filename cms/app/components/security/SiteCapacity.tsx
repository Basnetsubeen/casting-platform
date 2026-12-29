"use client";

import {useEffect, useState} from "react";
import {guardLeaving} from "../../lib/leave";
import {api} from "../../lib/api";
import {useCmsAuth} from "../../providers/CmsAuthProvider";
import {Activity, ChevronDown, Cast, Cpu, Minus, Plus, RotateCcw, Smartphone, Tv, Users, Network} from "lucide-react";
import "./capacity.css";

type Saved = { counts: number[]; reserve: number; revision: string; actor: string; savedAt: string };
const endpoint = "/api/network/capacity-plan";
const initial = [1500,700,700,4000,101,8].map(String);
const labels = ["Guest devices","IPTV screens","Casting receivers","IoT devices","Connections per guest device","Connections per other device"];
const icons = [Smartphone,Tv,Cast,Cpu,Users,Network];
const format = (n:number)=>n.toLocaleString("en-US");

export function SiteCapacity({limit}:{limit?:number}) {
  const [values, setValues] = useState(initial);
  const [reserve,setReserve] = useState(25);
  const {token} = useCmsAuth();
  const [saved, setSaved] = useState<Saved | null>();
  const [reload, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => {
    if (!token || saved !== undefined) return;
    const abort = new AbortController();
    setBusy(true);
    fail("");
    api<{plan: Saved | null}>(token, endpoint, {signal: abort.signal}).then(({plan}) => {
      if (abort.signal.aborted) return;
      setSaved(plan);
      setValues(plan?.counts.map(String) ?? initial);
      setReserve(plan?.reserve ?? 25);
      setBusy(false);
    }).catch(e => { if (!abort.signal.aborted) { fail(e.message); setBusy(false); } });
    return () => abort.abort();
  }, [token, reload, saved]);
  const counts = values.map(Number);
  const dirty = saved !== undefined && (reserve !== (saved?.reserve ?? 25) ||
    values.some((v,i) => v !== String(saved?.counts[i] ?? initial[i])));
  useEffect(() => {
    if (!dirty) return;
    guardLeaving("Leave without saving the capacity plan?");
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => { guardLeaving(null); window.removeEventListener("beforeunload", warn); };
  }, [dirty]);
  async function save() {
    if (!token || !ready || busy || saved === undefined) return;
    setBusy(true);
    fail("");
    try {
      const result = await api<{plan: Saved}>(token, endpoint, {method:"PUT", body:{counts, reserve, revision:saved?.revision ?? null}});
      setSaved(result.plan);
      setValues(result.plan.counts.map(String));
    } catch(e) { fail((e as Error).message); }
    finally { setBusy(false); }
  }
  const valid = (i:number)=>/^\d+$/.test(values[i]) && counts[i]<=1000000 && (i<4 || counts[i]>0);
  const ready = values.every((_,i)=>valid(i));
  const devices = counts.slice(0,4).reduce((a,b)=>a+b,0);
  const loads = counts.slice(0,4).map((x,i)=>x*counts[i===0?4:5]);
  const peak = loads.reduce((a,b)=>a+b,0);
  const minimum = Math.ceil(peak*100/(100-reserve));
  const change = (i:number,s:string)=>setValues(v=>v.map((x,j)=>j===i?s:x));
  function field(i:number) {
    const Icon=icons[i], min=i<4?0:1;
    return <div className="cap-field" key={i}>
      <label htmlFor={"cap-"+i}><Icon size={17} aria-hidden/>{labels[i]}</label>
      <div className="cap-step">
        <button type="button" aria-label={"Decrease "+labels[i]} disabled={!valid(i)||counts[i]<=min} onClick={()=>change(i,String(counts[i]-1))}><Minus size={16}/></button>
        <input id={"cap-"+i} type="number" inputMode="numeric" min={min} max={1000000} value={values[i]} aria-invalid={!valid(i)}
          onChange={e=>change(i,e.target.value)}/>
        <button type="button" aria-label={"Increase "+labels[i]} disabled={!valid(i)||counts[i]>=1000000} onClick={()=>change(i,String(counts[i]+1))}><Plus size={16}/></button>
      </div>
      {!valid(i)&&<small role="alert">Enter a whole number from {min} to 1,000,000.</small>}
    </div>;
  }
  return <details className="cap-plan">
    <summary>
      <span className="cap-emblem"><Activity size={21}/></span>
      <strong>Hotel capacity planner</strong>
      <span className="cap-totals">{ready ? format(devices)+" devices · "+format(peak)+" estimated connections":"Check your inputs"}</span>
      <ChevronDown size={18} className="cap-chevron"/>
    </summary>
    <fieldset className="cx-plain" disabled={busy || saved === undefined}>
    <div className="cap-content">
      <div>
        <div className="cap-label">Peak device counts
          <button type="button" className="btn btn-sm" onClick={()=>{setValues(initial);setReserve(25)}}><RotateCcw size={14}/> Reset</button>
        </div>
        <div className="cap-fields">{[0,1,2,3].map(field)}</div>
        <div className="cap-label">Traffic assumptions</div>
        <div className="cap-fields">{[4,5].map(field)}</div>
      </div>
      <section className="cap-report" aria-label="Estimated firewall capacity">
        <span>Minimum entries per appliance</span>
        <strong role="status">{ready?format(minimum):"—"}</strong>
        <div className="cap-reserve"><label htmlFor="reserve">Free capacity</label>
          <select id="reserve" value={reserve} onChange={e=>setReserve(Number(e.target.value))}>
            {[10,20,25,30,40,50].map(x=><option key={x} value={x}>{x}%</option>)}
          </select>
        </div>
        <div className="cap-strip" aria-hidden>{ready && peak>0 && loads.map((n,i)=><i key={i} style={{width:100*n/minimum+"%"}}/>)}</div>
        {[...loads,minimum-peak].map((n,i)=><div className="cap-line" key={i}><i/>{i===4?"Reserved entries":labels[i]}<b>{ready?format(n):"—"}</b></div>)}
        <div className="cap-check">{!ready?"Correct the highlighted values.":!limit?"Verify the limit on both appliances.":limit<minimum?format(minimum-limit)+" more entries needed on this appliance.":"Within this firewall’s "+format(limit)+" entry limit."}</div>
        {ready && loads[0]>262144 && <p role="alert">Guest demand exceeds one HA copy. Split the load before deployment.</p>}
      </section>
    </div>
    </fieldset>
    <div className="cap-save">
      <span role="status">{busy ? "Working…" : dirty ? "Unsaved estimates" : saved ? "Saved by " + saved.actor + " · " + new Date(saved.savedAt).toLocaleString() : saved === null ? "Example values" : "Waiting for saved plan"}</span>
      <button type="button" className="btn" disabled={busy} onClick={() => { if (!dirty || confirm("Discard unsaved estimates and reload?")) { setSaved(undefined); refresh(n => n+1); } }}>Reload saved</button>
      <button type="button" className="btn btn-primary" disabled={busy || saved === undefined || !ready || (!!saved && !dirty)} onClick={save}>Save capacity plan</button>
    </div>
    {error && <p role="alert">{error}</p>}
    <p>Planning only. These estimates leave firewall limits unchanged and exclude bandwidth, decoding and inspection throughput.</p>
  </details>;
}
