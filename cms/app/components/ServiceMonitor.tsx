"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, Bell, BellRing, CircleCheck, CircleHelp, CircleAlert, RefreshCw } from "lucide-react";
import Link from "next/link";
import { api } from "../lib/api";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import styles from "./monitor.module.css";

type Incident = { id: string; title: string; detail: string; openedAt: string; severity: string;
  ackBy: string | null; ackAt: string | null; clearedAt: string | null; reopenCount: number };
const states = { up: "Online", down: "Failed", unknown: "Unverified", warning: "Degraded" };
const modes = { active: "Automatic recovery enabled", paused: "Recovery paused", unavailable: "Watchdog unavailable", observe: "Monitoring only" };
const actions = { requested: "Recovery requested", submitted: "Waiting for verification", rejected: "Recovery request failed", failed: "Failure confirmed", restored: "Health restored" };
type Report = { checkedAt: number | null; stale: boolean; recovery: keyof typeof modes;
  services: { id: string; name: string; state: keyof typeof states; detail: string }[];
  events: { name: string; action: keyof typeof actions; at: number }[]; open: Incident[]; history: Incident[] };
const url = "/api/ops/monitor";
const format = (t: number | string) => new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const preference = "hotel-service-notifications";
function enabled() {
  try { return typeof Notification !== "undefined" && Notification.permission === "granted" && localStorage.getItem(preference) === "on"; }
  catch { return false; }
}

export function MonitorNotice({ token, here, visit }: { token: string; here: boolean; visit?: () => void }) {
  const [count, setCount] = useState(0);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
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
  if (here || (!count && !offline)) return null;
  return <div role="alert" className={styles.notice}>
    <BellRing size={19} aria-hidden />
    <strong>{offline ? "Live monitoring unavailable" : count + (count === 1 ? " service alert needs attention" : " service alerts need attention")}</strong>
    {visit ? <button onClick={visit}>Review alerts</button> : <Link href="/management?section=monitor">Review alerts</Link>}
  </div>;
}

export default function ServiceMonitor({ token }: { token: string }) {
  const { can } = useCmsAuth();
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [notify, setNotify] = useState(false);
  const [section, setSection] = useState("Open");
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
  async function acknowledge(id: string) {
    setBusy(id); setMessage("");
    try {
      await api(token, url + "/" + encodeURIComponent(id) + "/acknowledge", { method: "POST" });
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
  const incidents = (section === "Open" ? report?.open : report?.history) ?? [];
  return <section className={styles.monitor}>
    <header>
      <div><small>PROPERTY OPERATIONS</small><h1>Service monitor</h1>
        <p>{report?.checkedAt ? "Last check " + format(report.checkedAt) : "Waiting for a reading"} · Every 30 seconds</p>
      </div>
      <div className={styles.controls}>
        <button onClick={toggle} aria-pressed={notify}><Bell size={16}/> Browser alerts {notify ? "on" : "off"}</button>
        <button onClick={reload}><RefreshCw size={16}/> Refresh</button>
      </div>
    </header>
    {stale && <p className={styles.notice} role="alert">Checks are delayed. Previous readings may be out of date.</p>}
    {message && <p role="status">{message}</p>}
    {report && <>
      <div className={styles.strip}><Activity size={20}/><strong>{stale ? "Recovery status unknown" : modes[report.recovery]}</strong>
        <span>{report.open.filter(i => !i.ackAt).length} awaiting staff</span>
        <span>{report.services.filter(s => s.state === "unknown").length} unverified</span>
      </div>
      <nav aria-label="Monitor sections">{["Open", "Resolved", "Recovery log"].map(label =>
        <button key={label} onClick={() => setSection(label)} aria-pressed={section === label}>{label}{label === "Open" && " (" + report.open.length + ")"}</button>)}</nav>
      {section === "Recovery log" ? <div className={styles.log}>
        {!report.events.length && <p>No appliance recovery events reported.</p>}
        {report.events.map((e,i) => <article key={i}><strong>{e.name}</strong><span>{actions[e.action]}</span><time>{format(e.at * 1000)}</time></article>)}
      </div> : <div className={styles.log}>
        {!incidents.length && <p>{section === "Open" ? "No open incidents recorded." : "No recent resolutions."}</p>}
        {incidents.map(i => <article key={i.id} data-level={i.clearedAt ? "resolved" : i.severity}>
          <div><strong>{i.title}</strong><p>{i.detail}</p><small>First seen {format(i.openedAt)}
            {i.reopenCount > 0 && " · Reopened " + i.reopenCount + "×"}
            {i.ackBy && i.ackAt && " · Acknowledged by " + i.ackBy + " at " + format(i.ackAt)}
            {i.clearedAt && " · Resolved " + format(i.clearedAt)}</small></div>
          {!i.ackAt && !i.clearedAt && (can("devices.control") || can("config.manage")) &&
            <button disabled={!!busy || !!stale} onClick={() => acknowledge(i.id)}>{busy === i.id ? "Saving…" : "Acknowledge"}</button>}
        </article>)}
      </div>}
      <h2>Service checks</h2>
      <div className={styles.grid}>{report.services.map(s => {
        const state = stale ? "unknown" : s.state;
        const Icon = state === "up" ? CircleCheck : state === "unknown" ? CircleHelp : CircleAlert;
        return <article key={s.id} data-level={state}><span><Icon size={17}/> {states[state]}</span>
          <strong>{s.name}</strong><p>{stale ? "Awaiting fresh data" : s.detail}</p></article>;
      })}</div>
      <p>Browser alerts require an open, signed-in console. Acknowledging an incident leaves it open until checks confirm recovery.</p>
    </>}
  </section>;
}
