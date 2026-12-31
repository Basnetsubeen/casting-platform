"use client";

import { Activity, ArrowUp, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { propertyName } from "../lib/cms-config";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { known, Ranked } from "./charts";
import { Table } from "./gateway/kit";
import LineChart from "./LineChart";
import Report, { Chart } from "./Report";
import s from "./operationsAssistant.module.css";

const topics = {
  report: "Usage report", improve: "What needs attention?", wifi: "Wi-Fi", casting: "Casting",
  iptv: "IPTV", rooms: "Room devices", security: "Security", codes: "Wi-Fi codes",
};
type Topic = keyof typeof topics;
type Scope = { site?: string; unit?: string; region?: string; group?: string; brand?: string|null };
type Fact = {label:string; average:number|null; peak:number|null; delta:number|null; sites:number; matched:number; coverage:number; line?:(number|null)[]};
type Findings = {
  at:number; summary:string; journeys?:string; source?:"rules"|"fallback"|"local"; note?:string; steps?:string[];
  simulated?:boolean; mixed?:boolean; sites?:number; stale?:number; latest?:number;
  problems?:{hotel:string; metric:string; affected:number; readings:number}[]; facts?:Fact[]; times?:number[];
};
type Answer = {focus:Topic; days:number; report:Findings};

// Keep free text, including anything accidentally pasted, out of the API and logs.
function topic(text:string,previous?:Topic):Topic|undefined {
  if(/\b(reset|reboot|delete|restart|change|password|secret|run|send|apply|deploy|unlock)\b/i.test(text)) return;
  if(/\b(codes?|vouchers?|passes)\b/i.test(text)) return "codes";
  if(/\b(cast(?:ing)?|airplay|chromecast|receivers?)\b/i.test(text)) return "casting";
  if(/\b(iptv|channels?|tv|streams?|radio)\b/i.test(text)) return "iptv";
  if(/\b(wi.?fi|network|sessions?|bandwidth|internet|traffic)\b/i.test(text)) return "wifi";
  if(/\b(rooms?|tablets?|ipads?|devices?)\b/i.test(text)) return "rooms";
  if(/\b(security|threats?|firewall)\b/i.test(text)) return "security";
  if(/\b(issues?|wrong|attention|fix|improve|failures?|problems?|faults?|diagnos\w*)\b/i.test(text)) return "improve";
  if(/\b(usage|status|reports?|summary|brief|compare|analytics|health)\b/i.test(text)) return "report";
  if(/\b(week|day|hours?|days?|24h|7d|again|today)\b/i.test(text)) return previous;
}
const number=(value:number|null)=>value===null?"—":value.toLocaleString();
const change=(f:Fact)=>f.delta===null?"—":(f.delta>0?"+":"")+number(f.delta);
const period=(days:number)=>days===1?"Last 24 hours":"Last 7 days";
const source=(r:Findings)=>r.source==="local"?"Checks ranked by local AI":r.source==="fallback"?"Local model unavailable · rule-based checks":"Rule-based analysis";
function context(r:Findings) {
  return [
    r.mixed?"Contains simulated and live samples. Changes withheld.":r.simulated?"Simulated samples.":"",
    r.sites ? r.sites+" "+(r.sites===1?"hotel":"hotels")+" · "+r.stale+" missing recent readings":"",
    r.latest?"Latest reading · "+new Date(r.latest).toLocaleString():"",
  ].filter(Boolean);
}
const finding=(v:NonNullable<Findings["problems"]>[number])=>v.hotel+" · "+v.metric+" in "+v.affected+" of "+v.readings+" readings";
/** The same answer on paper, with a chart for each figure. */
function Printed({answer:{report:r}}:{answer:Answer}) {
  const lines=(r.facts??[]).filter(f=>known(f.line)), rows=(r.facts??[]);
  return <>
    <p><strong>{r.summary}</strong></p>
    {context(r).map(line=><p key={line} className="cx-hint">{line}</p>)}
    {!!r.times && !!lines.length && <div className="mr-charts">{lines.map(f=><LineChart key={f.label} title={f.label} times={r.times!} unit="" series={[{name:"Average",values:f.line!}]}/>)}</div>}
    {!!r.problems?.length && <Chart title="Most frequent issues, by readings affected"><Ranked rows={r.problems.map(v=>({name:v.hotel+" · "+v.metric,value:v.affected}))} unit={["reading","readings"]} empty=""/></Chart>}
    {!!rows.length && <Table head={["Metric","Average","Peak","Change","Coverage","Reporting","Comparable"]} empty="">{rows.map(f=><tr key={f.label} style={{cursor:"default"}}>
      <td>{f.label}</td><td>{number(f.average)}</td><td>{number(f.peak)}</td><td>{change(f)}</td><td>{f.coverage}%</td><td>{f.sites}</td><td>{f.matched}</td></tr>)}</Table>}
    {!!r.steps?.length && <><h3>Recommended checks</h3><ol>{r.steps.map(v=><li key={v}>{v}</li>)}</ol></>}
    {r.journeys && <><h3>Guest outcomes and follow-up</h3><p style={{whiteSpace:"pre-line"}}>{r.journeys}</p></>}
    <p className="cx-hint">{r.note} {source(r)}.</p>
  </>;
}

export default function OperationsAssistant({fleet=false,scope={},hotel}:{fleet?:boolean;scope?:Scope;hotel?:string}) {
  const {token,can}=useCmsAuth();
  const [open,show]=useState(false);
  const [days,range]=useState(1), [text,write]=useState(""), [answers,set]=useState<Answer[]>([]);
  const [busy,wait]=useState(false),[message,warn]=useState("");
  const dialog=useRef<HTMLDialogElement>(null), feed=useRef<HTMLDivElement>(null);
  const pending=useRef<AbortController|null>(null);
  const selection=!fleet?propertyName:scope.site?hotel??scope.site:
    [scope.region,scope.group,scope.unit,scope.brand===null?"Unassigned":scope.brand].filter(Boolean).join(" / ")||"All authorised hotels";
  const current=answers[0];
  useEffect(()=>{
    if(!open)return;
    const box=dialog.current!;
    box.showModal();
    return ()=>{pending.current?.abort();box.close();};
  },[open]);
  const close=()=>{pending.current?.abort();show(false);set([]);write("");warn("");wait(false);};
  const ask=async(focus?:Topic,span=days)=>{
    if(!token||busy)return;
    if(!focus){warn("I can read trends and suggest checks. Choose a topic below. I can’t run commands or display secrets.");return;}
    const controller=new AbortController();
    pending.current=controller;
    wait(true);warn("");write("");range(span);
    const timer=setTimeout(()=>{controller.abort();warn("Analysis timed out. Try a shorter period or one hotel.");wait(false);},20000);
    try {
      const report=await api<Findings>(token,fleet?"/api/fleet/brief":"/api/ops/brief",{
        method:"POST",body:{...scope,focus,days:span},signal:controller.signal,
      });
      if(!controller.signal.aborted){
        set(old=>[{focus,days:span,report},...old].slice(0,4));
        feed.current?.scrollTo(0,0);
      }
    } catch(e) {
      if(!controller.signal.aborted)warn(e instanceof Error?e.message:"Try again when reporting is available.");
    } finally {
      clearTimeout(timer);
      if(!controller.signal.aborted)wait(false);
    }
  };
  return <>
    <button type="button" className={s.trigger} onClick={()=>show(true)} aria-label="Ask Aurora" aria-haspopup="dialog" title="Ask Aurora">
      <Sparkles size={17} aria-hidden/><span>Ask Aurora</span>
    </button>
    {open && createPortal(<dialog ref={dialog} aria-label="Ask Aurora" onCancel={close} className={s.panel}
      onKeyDown={e=>e.stopPropagation()}>
      <header><div><small>{fleet?"FLEET":"CONTROLLER"}  /  READ ONLY</small><h2>Ask Aurora</h2><div>{selection}</div></div>
        <button type="button" onClick={close} aria-label="Close assistant"><X size={21}/></button></header>
      <div className={s.controls}>
        {[1,7].map(d=><button key={d} type="button" disabled={busy} aria-pressed={days===d}
          onClick={()=>current?void ask(current.focus,d):range(d)}>{period(d)}</button>)}
      </div>
      <div className={s.feed} ref={feed} aria-live="polite" aria-busy={busy}>
        {!answers.length && !busy && <div className={s.intro}>
          <Activity size={34}/><h3>What would you like to check?</h3>
          <p>Ask about usage, recurring faults or changes over time. The report compares the selected period with the one before it.</p>
          {fleet&&<p>Scope follows the hotel, branch or brand. List searches and status filters don’t apply.</p>}
        </div>}
        {busy && <p role="status">Checking recent readings…</p>}
        {answers.map((a,i)=>{
          const r=a.report;
          return <article key={r.at+"-"+i}>
            <div className={s.title}><b>{topics[a.focus]}</b><span>{period(a.days)}</span></div>
            <h3>{r.summary}</h3>
            {context(r).map(line=><div key={line}>{line}</div>)}
            {!!r.steps?.length && <section><b>Recommended checks</b><ol>{r.steps.map(v=><li key={v}>{v}</li>)}</ol></section>}
            {r.journeys && <details><summary>Guest outcomes and follow-up</summary>
              <p style={{whiteSpace:"pre-line"}}>{r.journeys}</p></details>}
            {!!r.facts?.length && <table>
              <thead><tr><th>Metric</th><th>Avg</th><th>Peak</th><th>Change</th></tr></thead>
              <tbody>{r.facts.map(f=><tr key={f.label}><th>{f.label}<small>{f.coverage}% coverage{fleet?" · "+f.sites+" reporting · "+f.matched+" comparable":""}</small></th>
                <td>{number(f.average)}</td><td>{number(f.peak)}</td><td>{change(f)}</td></tr>)}</tbody>
            </table>}
            {!!r.problems?.length && <details><summary>Most frequent issues</summary><ul>{r.problems.map((v,j)=><li key={j}>{finding(v)}</li>)}</ul></details>}
            <p>{r.note}</p><small>{source(r)} · {new Date(r.at).toLocaleString()}</small>
            <Report className={s.export} label="Report with charts" title={topics[a.focus]+": "+selection} sub={period(a.days)+", prepared "+new Date(r.at).toLocaleString()}>{()=><Printed answer={a}/>}</Report>
          </article>;
        })}
      </div>
      <footer>
        {message&&<p role="alert">{message}</p>}
        <div className={s.chips}>{(Object.keys(topics) as Topic[]).filter(k=>k!=="codes"||(!fleet&&can("guests.manage"))).map(k=>
          <button type="button" key={k} disabled={busy} onClick={()=>void ask(k)}>{topics[k]}</button>)}</div>
        <form onSubmit={e=>{
          e.preventDefault();
          void ask(topic(text,current?.focus),/\b(week|7\s*d(?:ays?)?)\b/i.test(text)?7:/\b(day|today|24\s*h(?:ours?)?)\b/i.test(text)?1:days);
        }}>
          <input aria-label="Ask about performance" placeholder="How was casting this week?" value={text} maxLength={240} autoComplete="off" spellCheck={false} onChange={e=>write(e.target.value)}/>
          <button type="submit" aria-label="Ask" disabled={busy||!text.trim()}><ArrowUp size={19}/></button>
        </form>
        <small>Only the topic, period and scope are sent. Closing clears this chat.</small>
      </footer>
    </dialog>,document.body)}
  </>;
}
