"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, Bell, BellRing, CircleCheck, CircleHelp, CircleAlert, RefreshCw, ChevronDown, ArrowRight, Radio } from "lucide-react";
import Link from "next/link";
import { GuestDiagnostics, type Diagnostics } from "./GuestDiagnostics";
import { api } from "../lib/api";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { PropertyQuality, type Quality } from "./Quality";
import styles from "./monitor.module.css";

type Incident = { id: string; title: string; detail: string; openedAt: string; severity: string;
  ackBy: string | null; ackAt: string | null; clearedAt: string | null; reopenCount: number };
const states = { up: "Online", down: "Failed", unknown: "Unverified", warning: "Degraded" };
const modes = { active: "Automatic recovery enabled", paused: "Recovery paused", unavailable: "Watchdog unavailable", observe: "No appliance watchdog" };
const actions = { retryOK:"Retry succeeded", retryFailed:"Retry failed", requested: "Recovery requested", submitted: "Waiting for verification", rejected: "Recovery request failed", failed: "Failure confirmed", restored: "Health restored" };
type Report = { diagnostics?: Diagnostics; quality?: Quality; checkedAt: number | null; stale: boolean; recovery: keyof typeof modes;
  trends?: { start: number; series: Record<string, (keyof typeof states | null)[]> };
  feeds?: Record<"primary" | "backup" | "standbyLost" | "unchecked" | "down", number>;
  services: { id: string; name: string; state: keyof typeof states; detail: string }[];
  events: { name: string; action: keyof typeof actions; at: number }[]; open: Incident[]; history: Incident[] };
const url = "/api/ops/monitor";
const format = (t: number | string) => new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const preference = "hotel-service-notifications";
function enabled() {
  try { return typeof Notification !== "undefined" && Notification.permission === "granted" && localStorage.getItem(preference) === "on"; }
  catch { return false; }
}

/** New service alerts, and whether the monitor itself still answers. Also sends the browser notification, if someone turned that on. */
export function useServiceAlerts(token: string | null) {
  const [count, setCount] = useState(0);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (!token) return;
    let live = true, busy = false;
    const load = async () => {
      if (busy || (document.hidden && !enabled())) return;
      busy = true;
      try {
        const status = await api<{ unacknowledged: number; stale: boolean; episodes: string[] }>(token, url + "?brief=1");
        if (!live) return;
        setOffline(status.stale);
        setCount(status.unacknowledged);
        if (enabled()) {
          try {
            const previous = new Set<string>(JSON.parse(localStorage.getItem(preference + "-last") || "[]"));
            if (status.episodes.some(id => !previous.has(id))) new Notification("Hotel service alert", { body: "Open Service monitor to review outstanding incidents.", tag: "hotel-service" });
            localStorage.setItem(preference + "-last", JSON.stringify(status.episodes));
          } catch { /* Some mobile browsers require a service worker. Keep the console alert. */ }
        }
      } catch { if (live) setOffline(true); }
      finally { busy = false; }
    };
    void load();
    const interval = setInterval(load, 30000);
    window.addEventListener("monitor-update", load);
    document.addEventListener("visibilitychange", load);
    return () => {
      live = false;
      clearInterval(interval);
      window.removeEventListener("monitor-update", load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [token]);
  return { count, offline };
}

type State = keyof typeof states;
const order: State[] = ["down", "warning", "unknown", "up"];
const destinations: Record<string, [string,string]> = {
  "casting-proxy": ["cast-controller", "Inspect casting"],
  "network-config-service": ["network-iptv", "Review the network"],
  "portal-service": ["network-iptv", "Review the network"],
  "guest-check": ["guest-test", "See what failed"],
  "pms-service": ["pms-integration", "Inspect the PMS link"],
  backend: ["backend-detail", "Inspect the backend"],
  backup: ["maintenance", "Review backups"],
};
const feedLabels = { primary:"Primary healthy", standbyLost:"Backup lost", backup:"Backup needed", down:"No signal", unchecked:"Incomplete" };
const shortTime = (t:number) => new Date(t).toLocaleTimeString(undefined, {hour:"2-digit",minute:"2-digit"});
function ServiceHistory({report, stale, visit}: {report: Report; stale:boolean; visit:(section:string)=>void}) {
  const {can} = useCmsAuth();
  const [filter,setFilter] = useState<State | "all">("all");
  const [expanded,setExpanded] = useState("");
  const [selected,setSelected] = useState<number | null>(null);
  const start = report.trends?.start ?? 0;
  const rows = report.services.map(s=>({...s, state: stale ? "unknown" as const : s.state}))
    .sort((a,b)=>order.indexOf(a.state)-order.indexOf(b.state) || a.name.localeCompare(b.name));
  const shown = rows.filter(s=>filter==="all" || s.state===filter);
  const feeds = report.feeds;
  const total = feeds && Object.values(feeds).reduce((sum,n)=>sum+n,0);
  const iptv = can("content.manage") ? "iptv" : "network-iptv";
  return <>
    {!stale && feeds && !!total && <aside className={styles.feeds}>
      <div><Radio aria-hidden size={21}/><strong>TV &amp; radio</strong><span>{total} {total===1?"channel":"channels"}</span>
        <button onClick={()=>visit(iptv)}>{iptv==="iptv"?"Channel diagnostics":"Network"} <ArrowRight size={16}/></button></div>
      <dl>{(Object.keys(feedLabels) as (keyof typeof feeds)[]).map(key=>
        <div key={key} data-feed={feeds[key] ? key : ""}><dt>{feedLabels[key]}</dt><dd>{feeds[key]}</dd></div>)}</dl>
    </aside>}
    {!stale && (report.diagnostics ? <GuestDiagnostics data={report.diagnostics} at={report.checkedAt??0}/> :
      <p role="status">Guest diagnostics unavailable. Retrying on the next check.</p>)}
    <PropertyQuality sample={stale?undefined:report.quality}/>
    <div className={styles.heading}><h2>Service checks</h2><span>Last hour, One minute per bar</span></div>
    <div className={styles.filters} role="group" aria-label="Filter service checks">
      {(["all",...order] as const).map(key=><button key={key} data-level={key} aria-pressed={filter===key}
        onClick={()=>{setFilter(key);setExpanded("");}}>
        {key==="all"?"All":states[key]} <b>{key==="all"?rows.length:rows.filter(r=>r.state===key).length}</b>
      </button>)}
    </div>
    <div className={styles.timeline}>
      {!shown.length && <p>No matching services. <button onClick={()=>setFilter("all")}>Show all</button></p>}
      {shown.map(s=>{
        const Icon = s.state==="up"?CircleCheck:s.state==="unknown"?CircleHelp:CircleAlert;
        const values = report.trends?.series[s.id] ?? [];
        const open = expanded===s.id;
        const position = selected===null?59:Math.min(59,Math.max(0,Math.round((selected-start)/60000)));
        const point = values[position];
        const destination = ["iptv-probe","iptv-hls","feeds"].includes(s.id) ? [iptv,"Review IPTV"] :
          ["room-tvs","tablets"].includes(s.id) && can("guests.manage") ? ["room-tablets","Review room devices"] : destinations[s.id];
        return <article key={s.id} data-level={s.state}>
          <button className={styles.row} aria-expanded={open} onClick={()=>{setExpanded(open?"":s.id);setSelected(null);}}>
            <strong>{s.name}</strong>
            <span className={styles.status}><Icon size={16} aria-hidden/>{states[s.state]}</span>
            <span className={styles.bars} aria-hidden>{values.map((v,i)=>
              <i key={i} data-state={v ?? ""} data-selected={open && position===i}
                title={shortTime(start+i*60000)+", "+(v ? states[v] : "No reading")}/>)}</span>
            <ChevronDown aria-hidden size={16}/>
          </button>
          {(!open && !stale && (s.state==="down" || s.state==="warning")) && <p>{s.detail}</p>}
          {open && <div className={styles.expanded}>
            <strong>{stale?"Live check unavailable":s.detail}</strong>
            {values.length===60 && <>
              <p>{values.filter(Boolean).length} of 60 minutes recorded, {values.filter(v=>v==="down").length} with failures, {values.filter(v=>v==="warning").length} degraded</p>
              <label>Inspect minute <output>{shortTime(start+position*60000)}, {point ? states[point] : "No reading"}</output>
                <input type="range" aria-label={"Inspect "+s.name+" minute"} min={0} max={59} value={position}
                  aria-valuetext={shortTime(start+position*60000)+" "+(point ? states[point] : "No reading")}
                  onChange={e=>setSelected(start+Number(e.target.value)*60000)}/>
              </label>
            </>}
            {destination && <button onClick={()=>visit(destination[0])}>{destination[1]} <ArrowRight size={15}/></button>}
          </div>}
        </article>;
      })}
    </div>
    <p>Each bar shows the worst check in that minute. Pale gaps have no reading. History starts again when the property API restarts.</p>
  </>;
}

export default function ServiceMonitor({ token, visit }: { token: string; visit:(section:string)=>void }) {
  const { can } = useCmsAuth();
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [notify, setNotify] = useState(false);
  const [section, setSection] = useState("Open");
  const [search,setSearch] = useState("");
  const [critical,setCritical] = useState(false);
  const generation = useRef(0);
  const reload = useCallback(async () => {
    const id = ++generation.current;
    try {
      const result = await api<Report>(token, url);
      if (id === generation.current) { setReport(result); setError(false); }
    } catch { if (id === generation.current) setError(true); }
  }, [token]);
  useEffect(() => {
    setNotify(enabled());
    const tick = () => { if (!document.hidden) void reload(); };
    tick();
    const timer = setInterval(tick, 30000);
    document.addEventListener("visibilitychange", tick);
    return () => { generation.current++; clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [reload]);
  async function acknowledge({id, severity, reopenCount}: Incident) {
    setBusy(id); setMessage("");
    try {
      await api(token, url + "/" + encodeURIComponent(id) + "/acknowledge", { method: "POST", body: { severity, reopenCount } });
      window.dispatchEvent(new Event("monitor-update"));
    } catch (e) { setMessage(e instanceof Error ? e.message : "Unable to acknowledge this incident."); }
    finally { await reload(); setBusy(""); }
  }
  async function toggle() {
    setMessage("");
    try {
      if (!notify && (typeof Notification === "undefined" || await Notification.requestPermission() !== "granted")) {
        setMessage("Browser notifications unavailable. Console alerts remain enabled."); return;
      }
      localStorage.setItem(preference, notify ? "off" : "on");
      setNotify(!notify);
      window.dispatchEvent(new Event("monitor-update"));
    } catch { setMessage("Could not change browser notifications."); }
  }
  const stale = error || report?.stale;
  const attention = report?.open.filter(i => !i.ackAt).length ?? 0;
  const urgent = report?.open.filter(i => i.severity === "critical").length ?? 0;
  const online = report?.services.filter(item => item.state==="up").length ?? 0;
  function showIncidents(criticalOnly:boolean) {
    setSection("Open");
    setSearch("");
    setCritical(criticalOnly);
  }
  const incidents = ((section === "Open" ? report?.open : report?.history) ?? []).filter(i =>
    (!critical || i.severity==="critical") && [i.title,i.detail,i.ackBy].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  return <section className={styles.monitor}>
    <header>
      <div>
        <small>PROPERTY HEALTH</small>
        <h2 className={styles.headline}>{stale ? "Waiting for a fresh reading" : !report ? "Checking services" :
          urgent ? urgent + (urgent === 1 ? " critical incident" : " critical incidents") :
          report.open.length ? report.open.length + (report.open.length===1?" open incident":" open incidents") : "No open incidents"}</h2>
        <p>{report?.checkedAt ? "Checked " + format(report.checkedAt) : "Waiting for a reading"} · Every 30 seconds</p>
      </div>
      <div className={styles.controls}>
        <button onClick={toggle} aria-pressed={notify}><Bell size={16}/> Browser alerts {notify ? "on" : "off"}</button>
        <button onClick={reload}><RefreshCw size={16}/> Refresh</button>
      </div>
    </header>
    {stale && <p className={styles.notice} role="alert">Checks are delayed. Previous readings may be out of date.</p>}
    {message && <p role="status">{message}</p>}
    {report && <>
      <div className={styles.summary}>
        <div>
          <strong>{stale ? "—" : online} / {report.services.length}</strong>Services online
          <div aria-hidden className={styles.meter}>{report.services.map(item=><i key={item.id} data-state={stale?"unknown":item.state}/>)}</div>
        </div>
        <button onClick={()=>showIncidents(false)}><strong>{attention}</strong>Awaiting staff <ArrowRight size={16}/></button>
        <button data-alarm={!!urgent} onClick={()=>showIncidents(true)}><strong>{urgent}</strong>Critical <ArrowRight size={16}/></button>
        {can("network.manage") && <Link href="/network#cables"><Activity size={19}/>Cable protection <ArrowRight size={16}/></Link>}
      </div>
      <div className={styles.strip}><strong>{stale ? "Recovery status unknown" : modes[report.recovery]}</strong>
        <span>{stale ? report.services.length : report.services.filter(s => s.state === "unknown").length} unverified</span>
      </div>
      <nav aria-label="Monitor sections">{["Open", "Resolved", "Recovery log"].map(label =>
        <button key={label} onClick={() => {setSection(label);setSearch("");setCritical(false);}} aria-pressed={section === label}>{label}{label === "Open" && " (" + report.open.length + ")"}</button>)}</nav>
      {section !== "Recovery log" && <div className={styles.search}>
        <input type="search" aria-label="Search incidents" placeholder="Search incidents or staff" value={search} onChange={e=>setSearch(e.target.value)}/>
        <button aria-pressed={critical} onClick={()=>setCritical(!critical)}>Critical only</button>
        {section==="Resolved" && <small>Latest 40 resolutions</small>}
      </div>}
      {section === "Recovery log" ? <div className={styles.log}>
        {!report.events.length && <p>No recovery events reported.</p>}
        {report.events.map((e,i) => <article key={i}><strong>{e.name}</strong><span>{actions[e.action]}</span><time>{format(e.at * 1000)}</time></article>)}
      </div> : <div className={styles.log}>
        {!incidents.length && <p>{search || critical ? "No matches for these filters." : section === "Open" ? "No open incidents recorded." : "No recent resolutions."}</p>}
        {incidents.map(i => <article key={i.id} data-level={i.clearedAt ? "resolved" : i.severity}>
          <div><strong>{i.title}</strong><p>{i.detail}</p><small>First seen {format(i.openedAt)}
            {i.reopenCount > 0 && ", Reopened " + i.reopenCount + "×"}
            {i.ackBy && i.ackAt && ", Acknowledged by " + i.ackBy + " at " + format(i.ackAt)}
            {i.clearedAt && ", Resolved " + format(i.clearedAt)}</small></div>
          {!i.ackAt && !i.clearedAt && (can("devices.control") || can("config.manage")) &&
            <button disabled={!!busy || !!stale} onClick={() => acknowledge(i)}>{busy === i.id ? "Saving…" : "Acknowledge"}</button>}
        </article>)}
      </div>}
      <ServiceHistory report={report} stale={!!stale} visit={visit}/>
      <p>Browser alerts require an open, signed-in console. Acknowledging an incident leaves it open until checks confirm recovery.</p>
    </>}
  </section>;
}
