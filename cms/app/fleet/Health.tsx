import { Activity, TrendingDown, ChevronRight } from "lucide-react";
import "./health.css";

export type HealthTotals = {
  averageScore: number | null; scored: number; online: number; forecast: number; lowScore: number;
  simulated:number;
  coverage:{service:string; count:number; up:number; failed:number; degraded:number; unknown:number}[];
  impacts: { service: string; count: number }[];
};
const actions: Record<string,[string,string]> = {
  "casting-proxy":["Casting","Review pairing and discovery errors, then verify room assignment."],
  "network-config-service":["Gateway","Check each WAN probe, the active route and pending changes."],
  "device-manager":["Device manager","Compare affected rooms and inspect switch connectivity."],
  "portal-service":["Guest Wi-Fi","Check portal readiness and address assignment."],
  "guest-check":["Guest networks","Open Network, Guest test in the hotel’s controller. It names the network and what fails."],
  "pms-service":["PMS link","Check the property system connection and synchronisation."],
  "iptv-hls":["TV streaming","Check failed streams and backup feeds before inspecting the encoder."],
  "iptv-probe":["Signal probe","Verify the headend interface and multicast reception."],
  "room-tvs":["Room TVs","Check the TV network for a common switch outage."],
  "tv-landing":["TV home","Verify the landing service and media availability."],
  "staff-webhook":["Staff notifications","Review the latest delivery attempt."],
  "systemd-networkd":["Network manager","Check interface assignments and link state."],
  tablets:["Room iPads","Check charging and Wi-Fi in the affected rooms."],
  backup:["Backups","Review the last backup and restore verification."],
  feeds:["TV and radio feeds","Check the primary and standby inputs at the headend."],
  backend:["Property API","Review database and backend readiness."],
  cms:["Staff console","Check access to the property API."],
  dnsmasq:["DHCP and DNS","Review address pool availability and DNS service."],
  nftables:["Firewall","Check the last confirmed gateway policy."],
  watchdog:["Watchdog","Review the appliance monitoring timer."],
};
const guestNames:Record<string,string>={"fleet-reporting":"Hotel reporting","guest-wifi":"Guest Wi-Fi","guest-iptv":"IPTV playback","guest-room":"Room controls","guest-cast":"Casting","guest-launch":"Receiver launch"};
export const names = (key:string) => guestNames[key] ?? actions[key]?.[0] ?? key;
const penalties = {failed:"Failed checks",degraded:"Degraded checks",coverage:"Unverified checks",
  devices:"Devices",tablets:"Overdue iPads",recovery:"Backup readiness",incidents:"Critical incidents"};
const state = {down:"Failed",warning:"Degraded",unknown:"Unverified",up:"Online"};
type State = keyof typeof state;
export type HealthReport = {
  at:number; simulated:boolean; losses:Record<keyof typeof penalties,number>;
  predictions:{id:string;reason:string;evidence:string}[];
  services:{id:string;state:State}[]; timeline:{at:number;score:number}[];
  /** Read by HotelCauses. Hotels on an older version send none. */
  causes?:unknown;
};
const time = (at:number) => new Date(at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});
export function Score({value}:{value?:number|null}) {
  return <strong className="fh-score" data-tone={value==null?"missing":value<80?"poor":value<90?"watch":"good"}>
    {value==null?"—":value}<small> / 100</small>
  </strong>;
}

export function FleetHealth({summary, filter, choose}:{
  summary:HealthTotals; filter:string; choose:(key:string)=>void;
}) {
  if (summary.scored===undefined) return null;
  const options = [["forecast","Early warnings",summary.forecast],["lowScore","Below 80",summary.lowScore],
    ["unscored","No score",summary.online-summary.scored]] as const;
  const toggle = (k:string) => choose(filter===k?"all":k);
  return <section className="fh fl-panel" aria-label="Fleet health">
    <div className="fh-grid">
      <div><strong><Activity size={17}/> Fleet health</strong>
        <Score value={summary.averageScore}/>
        <small>{summary.scored} of {summary.online} reporting hotels scored</small>
        {summary.simulated>0 && <small>{summary.simulated} with simulated checks</small>}
      </div>
      {options.map(([key,label,n])=><button key={key} aria-pressed={filter===key} onClick={()=>toggle(key)}>
        {label} <b>{n}</b><ChevronRight size={16}/></button>)}
    </div>
    {(summary.impacts.length>0 || filter.startsWith("service:")) && <div className="fh-impacts">
      <strong>Services to inspect</strong>
      {summary.impacts.map(({service,count})=><button key={service} aria-pressed={filter==="service:"+service}
        onClick={()=>toggle("service:"+service)}>{names(service)}, {count}</button>)}
      {filter.startsWith("service:") && <button onClick={()=>choose("all")}>Clear service filter</button>}
    </div>}
    {!!summary.coverage?.length && <details>
      <summary>All services, {summary.coverage.length}</summary>
      <div className="fl-scroll"><table aria-label="Service coverage">
        <thead><tr>{["Service","Online","Degraded","Failed","Unverified","No report","To inspect"].map(s=><th key={s}>{s}</th>)}</tr></thead>
        <tbody>{summary.coverage.map(s=><tr key={s.service}>
          <td>{names(s.service)}</td><td>{s.up}</td><td>{s.degraded}</td><td>{s.failed}</td>
          <td>{s.unknown}</td><td>{summary.online-s.up-s.degraded-s.failed-s.unknown}</td>
          <td>{s.count ? <button aria-label={"Inspect "+names(s.service)} aria-pressed={filter==="service:"+s.service}
            onClick={()=>toggle("service:"+s.service)}>{s.count} {s.count===1?"hotel":"hotels"}</button> : "—"}</td>
        </tr>)}</tbody>
      </table></div>
      <p>Counts cover reporting hotels in the selected brand. A service without a report may be unavailable or not installed.</p>
    </details>}
    <details><summary>How scores and warnings work</summary>
      <p>The average gives each scored hotel equal weight within the selected brand. Offline hotels are listed separately.
        Open a hotel to see its deductions from 100. Warnings flag repeated interruptions, persistent degradation or growing device faults.
        A falling score can trigger a projection up to ten minutes ahead. These estimates use recent checks and never restart equipment.</p>
    </details>
  </section>;
}
export const serviceFilterName = (filter:string) => names(filter.slice(8))+", review";

export function HotelHealth({score,report}:{score?:number|null;report?:HealthReport|null}) {
  if (score===undefined) return null;
  if (score==null || !report?.services) return <section className="fh fl-panel"><strong>Health score unavailable</strong>
    <p>Waiting for a fresh property report with verified service checks.</p></section>;
  const {timeline, predictions, services, losses} = report;
  const ranked = [...services].sort((a,b)=>Object.keys(state).indexOf(a.state)-Object.keys(state).indexOf(b.state));
  const learning = timeline.length<3 || report.at-timeline[0].at<90000;
  return <section className="fh fl-panel" aria-label="Hotel health">
    <div className="fh-report">
      <div><strong><Activity size={17}/> Hotel health</strong><Score value={score}/>
        <small>{report.simulated?"Simulated service checks, ":""}Updated {time(report.at)}</small></div>
      <div><strong>Recent scores</strong>
        <div className="fh-chart" aria-label="Score history">{timeline.map(p=>
          <i key={p.at} data-low={p.score<80} title={time(p.at)+", "+p.score+"/100"} style={{height:Math.max(4,p.score)+"%"}}/>)}</div>
        <small>{timeline.length} readings, {time(timeline[0].at)} – {time(report.at)}</small>
      </div>
      <div><strong>Score deductions</strong>
        {score===100 && <small>No points deducted</small>}
        {(Object.keys(penalties) as (keyof typeof penalties)[]).filter(key=>losses[key]>0).map(key=>
          <div className="fh-loss" key={key}>{penalties[key]} <b>−{losses[key]}</b></div>)}</div>
    </div>
    <h3><TrendingDown size={17}/> Early warnings</h3>
    {predictions.length===0 && <p>{learning?"Gathering independent readings for trend detection.":"No recent patterns met the warning thresholds."}</p>}
    {predictions.map(p=><div className="fh-signal" key={p.id+p.reason}>
      <strong>{names(p.id)}, {p.reason}</strong><span>{p.evidence}</span>
      <p>{actions[p.id]?.[1]}</p></div>)}
    <details><summary>Service checks, {services.filter(s=>s.state==="up").length} of {services.length} online</summary>
      <div className="fh-services">{ranked.map(s=><div key={s.id} data-state={s.state}>
        {names(s.id)} <b>{state[s.state]}</b>
        {["warning","down"].includes(s.state) && <small>{actions[s.id]?.[1]}</small>}</div>)}</div>
    </details>
  </section>;
}
