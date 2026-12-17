"use client";

import { useEffect, useState } from "react";
import { api } from "../lib/api";
import styles from "./monitor.module.css";

type Settings = { hotelName: string; consoleUrl: string; host: string; port: number; security: "starttls" | "tls" | "none"; user: string;
  from: string; recipients: string[]; thresholdMinutes: number; warnings: boolean;
  passwordSet: boolean; ready: boolean; lastError: { at: string; message: string } | null };
const url = "/api/admin/alerts/email";

export default function AlertEmail({ token }: { token: string }) {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [form, setForm] = useState({ hotelName: "", consoleUrl: "", host: "", port: "", security: "starttls", user: "", from: "", recipients: "", thresholdMinutes: "", warnings: true });
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const show = (s: Settings) => {
    setSaved(s);
    setPassword("");
    setForm({ ...s, port: String(s.port), thresholdMinutes: String(s.thresholdMinutes), recipients: s.recipients.join("\n") });
  };
  useEffect(() => {
    api<Settings>(token, url).then(show).catch(() => setMsg({ ok: false, text: "Could not load the email settings." }));
  }, [token]);
  const set = (patch: Partial<typeof form>) => setForm(f => ({ ...f, ...patch }));
  async function run(kind: "save" | "test" | "forget") {
    setBusy(kind); setMsg(null);
    try {
      if (kind === "test") {
        await api(token, url + "/test", { method: "POST" });
        setMsg({ ok: true, text: "Test email sent with the saved settings. Check the inbox." });
      } else {
        const { hotelName, consoleUrl, host, security, user, from, warnings } = form;
        const next = await api<Settings>(token, url, { method: "PUT", body: kind === "forget" ? { password: null } : {
          hotelName, consoleUrl, host, security, user, from, warnings, port: Number(form.port), thresholdMinutes: Number(form.thresholdMinutes),
          recipients: form.recipients.split(/[\s,;]+/).filter(Boolean), ...(password && { password }) } });
        if (kind === "forget") setSaved(next); else show(next);
        setMsg({ ok: true, text: kind === "forget" ? "Saved password removed." : next.ready ? "Saved. Alert emails are on."
          : "Saved. Emails stay off until the hotel name, mail server, From address and a recipient are filled in." });
      }
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "Something went wrong." }); }
    finally { setBusy(""); }
  }
  return <section className="panel">
    <div className="panel-head"><div>
      <h2 className="panel-title">Email alerts</h2>
      <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>{!saved ? "Loading…" : saved.ready ? "On. The people below are emailed about alerts nobody has acknowledged." : "Off until the hotel name, mail server, From address and a recipient are saved."}</div>
    </div></div>
    <form onSubmit={e => { e.preventDefault(); void run("save"); }} className={styles.email}>
      {msg && <p className={`notice ${msg.ok ? "notice-ok" : "notice-error"}`} role={msg.ok ? "status" : "alert"} style={{ margin: 0 }}>{msg.text}</p>}
      {saved?.lastError && <p className="notice notice-error" style={{ margin: 0 }}>Last email problem, {new Date(saved.lastError.at).toLocaleString()}: {saved.lastError.message}</p>}
      <div className={styles.fields}>
        <label className="field"><span>Hotel name</span>
          <input className="input" value={form.hotelName} maxLength={80} onChange={e => set({ hotelName: e.target.value })} /></label>
        <label className="field"><span>Console address</span>
          <input className="input mono" type="url" value={form.consoleUrl} onChange={e => set({ consoleUrl: e.target.value })} placeholder="https://console.hotel.example" /></label>
        <label className="field"><span>Mail server</span>
          <input className="input mono" value={form.host} onChange={e => set({ host: e.target.value })} placeholder="mail.example.com" /></label>
        <label className="field"><span>Port</span>
          <input className="input mono" type="number" min={1} max={65535} required value={form.port} onChange={e => set({ port: e.target.value })} /></label>
        <label className="field"><span>Security</span>
          <select className="select" value={form.security} onChange={e => set({ security: e.target.value })}>
            <option value="starttls">STARTTLS (usually port 587)</option>
            <option value="tls">TLS (usually port 465)</option>
            <option value="none">None (not encrypted)</option>
          </select></label>
        <label className="field"><span>User name</span>
          <input className="input mono" autoComplete="off" value={form.user} onChange={e => set({ user: e.target.value })} /></label>
        <label className="field"><span>Password</span>
          <input className="input mono" type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} placeholder={saved?.passwordSet ? "Saved. Leave blank to keep" : "Not set"} /></label>
        <label className="field"><span>From address</span>
          <input className="input mono" type="email" value={form.from} onChange={e => set({ from: e.target.value })} /></label>
        <label className="field"><span>Email when an alert lasts (minutes)</span>
          <input className="input mono" type="number" min={0} max={60} required value={form.thresholdMinutes} onChange={e => set({ thresholdMinutes: e.target.value })} /></label>
        <label className="field" style={{ gridColumn: "1 / -1" }}><span>Recipients, one per line, up to 10</span>
          <textarea className="input mono" rows={3} value={form.recipients} onChange={e => set({ recipients: e.target.value })} /></label>
      </div>
      <label className="toggle"><input type="checkbox" checked={form.warnings} onChange={e => set({ warnings: e.target.checked })} />
        <span>Email warnings too, not only critical alerts.</span></label>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        {saved?.passwordSet && <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => run("forget")}>Remove saved password</button>}
        <button type="button" className="btn btn-sm" disabled={!!busy || !saved?.ready} onClick={() => run("test")}>{busy === "test" ? "Sending…" : "Send test email"}</button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={!!busy || !saved}>{busy === "save" ? "Saving…" : "Save"}</button>
      </div>
    </form>
  </section>;
}
