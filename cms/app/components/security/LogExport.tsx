"use client";

import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Num, Panel, Pick, Text, Tick } from "../gateway/kit";
import s from "../security.module.css";
import { time } from "./useSecurity";

type Settings = { enabled: boolean; name: string; host: string; port: number; transport: "tls" | "tcp" | "udp"; format: "json" | "cef"; ca: string; threats: boolean; changes: boolean; alerts: boolean };
type View = Settings & { lastSent: number | null; sent: number; lastError: string | null };
const PATH = "/api/security/log-export";

/** Security → Log export. */
export default function LogExport() {
  const { token } = useCmsAuth();
  const [saved, setSaved] = useState<View | null>(null), [draft, setDraft] = useState<Settings | null>(null);
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!token) return;
    const load = () => api<View>(token, PATH).then(setSaved, (e: Error) => setMessage({ text: e.message, bad: true }));
    void load(); const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [token]);
  if (!saved) return <section className="panel"><div className="empty">{message ? <p role="alert">{message.text}</p> : "Loading…"}</div></section>;
  const v = draft ?? saved, set = (change: Partial<Settings>) => setDraft({ ...v, ...change });
  async function run(work: () => Promise<string>) {
    setBusy(true); setMessage(null);
    try { setMessage({ text: await work() }); } catch (e) { setMessage({ text: (e as Error).message, bad: true }); } finally { setBusy(false); }
  }
  const save = () => run(async () => {
    const { enabled, name, host, port, transport, format, ca, threats, changes, alerts } = v;
    setSaved(await api<View>(token!, PATH, { method: "PUT", body: { enabled, name, host, port, transport, format, ca, threats, changes, alerts } })); setDraft(null);
    return "Saved.";
  });
  return <div className={s.root}>
    <section className="panel">
      <div className="panel-head"><div><h2 className="panel-title">Log server</h2><div className="cx-hint">Sends events to the group’s security system (SIEM) as they happen. Guests’ names and devices are left out.</div></div>
        <span className={"status " + (!saved.enabled ? "" : saved.lastError ? "status-offline" : saved.lastSent ? "status-online" : "status-unknown")} role="status">{!saved.enabled ? "Off" : saved.lastError ? "Not sending" : saved.lastSent ? "Sending" : "Nothing sent yet"}</span></div>
      <div className={s.body}>
        {saved.enabled && saved.lastError && <p className="notice notice-error" role="alert">{saved.lastError}</p>}
        <div className="form-grid">
          <Tick label="Send events" checked={v.enabled} onChange={(enabled) => set({ enabled })} />
          <Text label="Server" value={v.host} placeholder="logs.example.com" onChange={(host) => set({ host })} />
          <Num label="Port" value={v.port} min={1} max={65535} onChange={(port) => set({ port })} />
          <Pick label="Connection" value={v.transport} options={[["tls", "TLS, encrypted"], ["tcp", "TCP"], ["udp", "UDP"]]} onChange={(t) => set({ transport: t as "tls", port: v.port === 6514 || v.port === 514 ? (t === "tls" ? 6514 : 514) : v.port })} hint={v.transport === "tls" ? undefined : v.transport === "udp" ? "Not encrypted, and lost messages aren’t noticed." : "Not encrypted. Use it only inside the hotel’s own network."} />
          <Pick label="Format" value={v.format} options={[["json", "Syslog with JSON"], ["cef", "CEF"]]} onChange={(f) => set({ format: f as "json" })} hint="CEF suits most security systems. JSON is easier to read." />
          <Text label="Name of this hotel in the logs" value={v.name} onChange={(name) => set({ name })} />
          {v.transport === "tls" && <label className="field span-2"><span>Server’s own certificate authority</span><textarea className="input mono" rows={3} value={v.ca} placeholder="-----BEGIN CERTIFICATE-----" onChange={(e) => set({ ca: e.target.value })} /><small className="cx-hint">Leave empty when the server has a public certificate.</small></label>}
          <Tick label="Threats" hint="What was found or blocked, with the hotel device. Guest devices show only their network." checked={v.threats} onChange={(threats) => set({ threats })} />
          <Tick label="Staff changes" hint="Who changed what, and whether it was allowed." checked={v.changes} onChange={(changes) => set({ changes })} />
          <Tick label="Alerts" hint="When a service or device alert opens and clears." checked={v.alerts} onChange={(alerts) => set({ alerts })} />
        </div>
        {message && <p className={"notice" + (message.bad ? " notice-error" : "")} role={message.bad ? "alert" : "status"}>{message.text}</p>}
        <div className={s.actions}>
          <button type="button" className="btn btn-primary" disabled={busy || !draft} onClick={() => void save()}>{busy ? "Working…" : "Save"}</button>
          {draft && <button type="button" className="btn" disabled={busy} onClick={() => setDraft(null)}>Discard</button>}
          <button type="button" className="btn" disabled={busy || !!draft || !saved.host} onClick={() => void run(async () => (await api<{ message: string }>(token!, PATH + "/test", { method: "POST" })).message)}>Send a test</button>
        </div>
      </div>
    </section>
    {saved.enabled && <Panel title="Sending"><div className={s.body}><dl className={s.facts}><div><dt>Last sent</dt><dd>{saved.lastSent ? time(saved.lastSent) : "Not since the last restart"}</dd></div><div><dt>Events since the last restart</dt><dd>{saved.sent.toLocaleString()}</dd></div></dl>
      <p className="cx-hint">Events wait here while the server can’t be reached, then go out in order.</p></div></Panel>}
  </div>;
}
