import { useEffect, useState } from "react";
import { ArrowRight, Cast, CheckCircle2, Clapperboard, MonitorPlay, RefreshCw, Tablet, Tv, Wifi } from "lucide-react";
import { api } from "../lib/api";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import css from "./quality.module.css";

const services={
  wifi:["Wi-Fi sign-in",Wifi,"Sessions accepted by the portal. Check plan availability, sign-in methods and gateway sync."],
  pair:["Cast pairing",Cast,"Pairing requests confirmed by the proxy. Check room assignment, current codes and receiver reachability."],
  watch:["Stream requests",MonitorPlay,"HLS watch requests accepted. Check channel availability, conversion capacity and headend access."],
  playback:["Player starts",Clapperboard,"Reported starts versus unavailable reports. Inspect playback diagnostics, alternate feeds and player compatibility."],
  tablet:["iPad actions",Tablet,"Room actions accepted by the iPad API. Check the stay, device enrolment and room controller."],
  tv:["TV actions",Tv,"Room actions accepted by the TV API. Check TV enrolment, guest access and request availability."],
} as const;
type Key=keyof typeof services;
const keys=Object.keys(services) as Key[];
type Counts={ok:number;failed:number;refused:number;slow:number};
type Rates=Record<Key,Counts>;
type Host={release:string|null;slot:string|null;confirmed:boolean|null;diskFree:number|null;memoryFree:number|null;uptime:number|null};
export type Quality={at:number;minutes:number;host:Host|null;current:Rates;previous:Rates};
type Row={id:string;name:string;region:string;brand:string|null;at?:number;simulated?:boolean;host?:Host;
  current?:Counts;previous:Counts|null;pressure:boolean;problems:Key[];minutes?:number};
type Group={release:string;simulated:boolean;hotels:number;confirmed:number;pressure:number;faults:number;current:Counts};
type Summary={includedSimulations:number;groupCount:number;cohorts:Group[];total:number;complete:number;reporting:number;risk:number;trial:number;capacity:number;simulated:number;active:number;
  rates:Rates;releases:string[];rows:Row[]};
const total=(b:Counts)=>b.ok+b.failed+b.refused;
const rate=(b:Counts)=>total(b)?(100*b.ok/total(b)).toFixed(1)+"%":"—";
const percent=(value:number|null)=>value==null?"Unknown":value+"%";
const time=(at:number)=>new Date(at).toLocaleTimeString(undefined,{hour:"2-digit",minute:"2-digit"});
const num=(n:number)=>n.toLocaleString();
function Appliance({host}:{host?:Host|null}){
  if(!host)return <span>OS data unavailable</span>;
  return <div className={css.host}>
    <strong>{host.release?"OS "+host.release:"Release unknown"} {host.slot && " · Slot "+host.slot}</strong>
    <span>{host.confirmed==null?"Boot unverified":host.confirmed?"Boot confirmed":"Awaiting confirmation"}
      {host.uptime!=null && " · Up "+(host.uptime<3600?Math.floor(host.uptime/60)+"m":Math.floor(host.uptime/3600)+"h")}</span>
    <span>Disk free <b data-low={host.diskFree!=null && host.diskFree<10}>{percent(host.diskFree)}</b>
      {" · "}Memory available <b data-low={host.memoryFree!=null && host.memoryFree<10}>{percent(host.memoryFree)}</b></span>
  </div>;
}
function Outcome({value,previous,service}:{value:Counts;previous?:Counts|null;service:Key}){
  if(!total(value)) return <span>No activity</span>;
  return <div className={css.outcome}>
    <strong>{rate(value)} {service==="playback"?"started":"accepted"} · {num(total(value))} reports</strong>
    <span>{num(value.failed)} failed {service!=="playback" && " · "+num(value.refused)+" refused · "+num(value.slow)+" slow"}</span>
    {previous && total(previous)>0 && <span>Previous 15 min · {rate(previous)}</span>}
  </div>;
}
function Metrics({rates,selected,choose}:{rates:Rates;selected:Key;choose:(k:Key)=>void}){
  return <>
    <div className={css.metrics}>{keys.map(k=>{
      const [label,Icon]=services[k],b=rates[k],n=total(b);
      return <button type="button" key={k} aria-pressed={selected===k} onClick={()=>choose(k)}>
        <span><Icon size={17}/>{label}</span>
        <strong>{rate(b)}</strong>
        <small>{n?num(b.ok)+" of "+num(n):"No activity"}</small>
        <div className={css.bar}>{n>0 && <>
          <i style={{width:b.ok*100/n+"%"}}/><i style={{width:b.refused*100/n+"%"}}/><i style={{width:b.failed*100/n+"%"}}/>
        </>}</div>
      </button>;
    })}</div>
    <div className={css.help}>
      <p>{services[selected][2]}</p>
      <small>Green shows accepted outcomes, amber shows refused requests (4xx) and red shows failures. Slow responses took at least two seconds.
        Player reports count starts and unavailability only. No activity means the rate is unknown.</small>
    </div>
  </>;
}

export function PropertyQuality({sample}:{sample?:Quality}){
  const [selected,choose]=useState<Key>("wifi");
  return <section className={css.scope}>
    <h2>Guest service quality</h2>
    {!sample?<p>Waiting for a current service report.</p>:<>
      <p>Last 15 minutes · Updated {time(sample.at)}{sample.minutes<15 && " · Partial window"}</p>
      <Metrics rates={sample.current} selected={selected} choose={choose}/>
      <div className={css.local}>
        <div><h3>{services[selected][0]}</h3><Outcome value={sample.current[selected]} previous={sample.minutes>=30?sample.previous[selected]:null} service={selected}/></div>
        <div><h3>Appliance</h3><Appliance host={sample.host}/></div>
      </div>
    </>}
  </section>;
}

export function FleetQuality({showHotel}:{showHotel:(id:string)=>void}){
  const {token}=useCmsAuth();
  const [service,choose]=useState<Key>("wifi"),[filter,select]=useState("all"),[release,version]=useState("");
  const [q,search]=useState(""),[page,go]=useState(1),[revision,reload]=useState(0);
  const [result,set]=useState<{url:string;data:Summary;at:number}>(),[error,fail]=useState("");
  const url="/api/fleet/quality?"+new URLSearchParams({service,filter,page:String(page),q,...(release?{release}:{})});
  useEffect(()=>{
    if(!token)return;
    let live=true,timer:ReturnType<typeof setTimeout>;
    async function load(){
      try {
        const data=await api<Summary>(token!,url);
        if(!live)return;
        if(!data.rows.length && page>1){go(1);return;}
        set({url,data,at:Date.now()});fail("");
      } catch(e) {
        if(live){set(undefined);fail(e instanceof Error?e.message:"Unable to load reports.");}
      } finally {if(live)timer=setTimeout(load,30000);}
    }
    timer=setTimeout(load,200);
    return ()=>{live=false;clearTimeout(timer);};
  },[token,url,page,revision]);
  const data=result?.url===url?result.data:undefined;
  const options=Array.from(new Set([...(result?.data.releases??[]),...(release?[release]:[])]));
  const filters=[
    ["all","All hotels",data?.complete],["risk","Needs review",data?.risk],["capacity","Low capacity",data?.capacity],
    ["trial","Boot pending",data?.trial],["missing","No report",data?data.complete-data.reporting:undefined],["live","Live only",data?data.reporting-data.simulated:undefined],["simulated","Simulated",data?.simulated],
  ] as const;
  return <section className={css.scope}>
    <header className="fl-flex">
      <div><h1>Service quality</h1><p>Guest outcomes in the last 15 minutes{data && result && ", updated "+time(result.at)}</p></div>
      <div className={css.tools}>
        <input type="search" value={q} maxLength={100} placeholder="Hotel, brand or region" aria-label="Find hotels" onChange={e=>{search(e.target.value);go(1);}}/>
        <select value={release} aria-label="OS release" onChange={e=>{version(e.target.value);go(1);}}>
          <option value="">All OS releases</option>{options.map(v=><option key={v}>{v}</option>)}
        </select>
        <button className="fl-btn" aria-label="Refresh quality" onClick={()=>reload(revision+1)}><RefreshCw size={16}/></button>
      </div>
    </header>
    <div className={css.filters}>{filters.map(([key,title,n])=>
      <button key={key} aria-pressed={filter===key} onClick={()=>{select(key);go(1);}}>{title} <b>{n??"…"}</b></button>)}</div>
    {data?<><div className={css.summary}>
      <CheckCircle2 size={17}/>{num(data.reporting)} of {num(data.complete)} reporting · {num(data.active)} with activity in this view
      {data.includedSimulations>0 && <strong>Includes simulated hotels</strong>}
    </div>
    <Metrics rates={data.rates} selected={service} choose={k=>{choose(k);go(1);}}/>
    {data.groupCount>0 && <details className={css.table}>
      <summary>Compare OS releases · {services[service][0]}</summary>
      <p>All search matches with a known release, before status and release filters. Select a release to inspect its hotels.
        {data.groupCount>25 && " Showing the 25 largest groups."}</p>
      {data.cohorts.map(g=><article key={g.release+String(g.simulated)}>
        <div><button className="fl-name" onClick={()=>{version(g.release);select(g.simulated?"simulated":"live");go(1);}}>
          OS {g.release} <ArrowRight size={15}/></button>
          <small>{g.simulated?"Simulated":"Live"} · {g.hotels} {g.hotels===1?"hotel":"hotels"}</small></div>
        <Outcome value={g.current} service={service}/>
        <div>{g.confirmed} of {g.hotels} boots confirmed<small>{g.pressure} low on capacity</small></div>
        <strong>{g.faults} flagged for {services[service][0]}</strong>
      </article>)}
      <p>Different hardware, traffic and network conditions can affect these rates.</p>
    </details>}
    <div className={css.table}>
      <h2>{services[service][0]} · {num(data.total)} {data.total===1?"hotel":"hotels"}</h2>
      {!data.total && <p>No hotels match these filters.</p>}
      {data.rows.map(row=><article key={row.id}>
        <div><button className="fl-name" onClick={()=>showHotel(row.id)}>{row.name} <ArrowRight size={15}/></button>
          <small>{[row.brand,row.region].filter(Boolean).join(" · ")}</small>
          <small>{row.simulated?"Simulated · ":""}{row.at?time(row.at):"No current report"}{row.minutes!=null && row.minutes<15?" · Partial window":""}</small></div>
        {row.current?<Outcome service={service} value={row.current} previous={row.previous}/>:<span>Unknown</span>}
        <Appliance host={row.host}/>
        <div className={css.flags}>
          {row.problems.map(k=><button key={k} onClick={()=>{choose(k);go(1);}}>Review {services[k][0]}</button>)}
          {row.pressure && <strong>Low capacity</strong>}
          {row.host?.confirmed===false && <strong>Check boot</strong>}
        </div>
      </article>)}
    </div>
    {data.total>25 && <div className="fl-actions"><button className="fl-btn" disabled={page===1} onClick={()=>go(page-1)}>Previous</button>
      Page {page} of {Math.ceil(data.total/25)}
      <button className="fl-btn" disabled={page*25>=data.total} onClick={()=>go(page+1)}>Next</button></div>}
    <p>Review starts at 10 outcomes with at least 10% failed or 25% slow. Capacity flags appear below 10% available disk or memory.
      Results include partial windows after a restart. Previous rates appear after 30 minutes of monitoring.</p></>:
      error?<p role="alert">{error}</p>:<p>Loading service reports…</p>}
  </section>;
}
