"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { sampleWelcome, type FiasCfg, type OhipCfg, type PmsAdapter, type PmsConfig, type PmsEvent, type PmsStatus } from "./types";

const FIAS_DEFAULT: FiasCfg = { mode: "connect", host: "", port: 0, keepAliveSec: 60, charset: "utf-8" };
const OHIP_DEFAULT: OhipCfg = { gatewayUrl: "", clientId: "", appKey: "", hotelId: "", pollSec: 60 };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "Never");
const stateClass = (s: PmsStatus["state"]) => (s === "connected" ? "status-online" : s === "connecting" ? "status-degraded" : s === "error" ? "status-offline" : "");

/** Rooms and devices, Property system: pick the interface, set it up, test it, watch it. */
export default function PmsPanel() {
  const { token, can } = useCmsAuth();
  const manage = can("config.manage");
  const [cfg, setCfg] = useState<PmsConfig | null>(null);
  const [adapter, setAdapter] = useState<PmsAdapter>("manual");
  const [fias, setFias] = useState<FiasCfg>(FIAS_DEFAULT);
  const [port, setPort] = useState("");
  const [ohip, setOhip] = useState<OhipCfg>(OHIP_DEFAULT);
  const [secret, setSecret] = useState("");
  const [nameFormat, setNameFormat] = useState("");
  const [sentence, setSentence] = useState("");
  const [ignoreZeros, setIgnoreZeros] = useState(true);
  const [roomStatus, setRoomStatus] = useState(false);
  const [guestBill, setGuestBill] = useState<PmsConfig["guestBill"]>("off");
  const [status, setStatus] = useState<PmsStatus | null>(null);
  const [events, setEvents] = useState<PmsEvent[]>([]);
  const [room, setRoom] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<"" | "save" | "test" | "resync" | "token">("");
  const [newToken, setNewToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const apply = useCallback((c: PmsConfig) => {
    setCfg(c);
    setAdapter(c.adapter);
    setFias(c.fias ?? FIAS_DEFAULT);
    setPort(c.fias?.port ? String(c.fias.port) : "");
    setOhip(c.ohip ?? OHIP_DEFAULT);
    setSecret("");
    setNameFormat(c.nameFormat);
    setSentence(c.welcomeSentence);
    setIgnoreZeros(c.ignoreZeros);
    setGuestBill(c.guestBill ?? "off");
    setRoomStatus(!!c.roomStatus);
  }, []);

  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      setStatus(await api<PmsStatus>(token, "/api/pms/status"));
      setEvents(await api<PmsEvent[]>(token, `/api/pms/events${room.trim() ? `?room=${encodeURIComponent(room.trim())}` : ""}`));
    } catch {
      /* keep the last view; the next tick retries */
    }
  }, [token, room]);

  useEffect(() => {
    if (!token || !manage) return;
    api<PmsConfig>(token, "/api/pms/config").then(apply).catch((e) => setMsg({ ok: false, text: (e as Error).message }));
  }, [token, manage, apply]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  const body = () => ({
    adapter,
    ...(adapter === "fias" ? { fias: { ...fias, port: parseInt(port, 10) || 0 } } : {}),
    ...(adapter === "ohip" ? { ohip: { ...ohip, ...(secret ? { clientSecret: secret } : {}) } } : {}),
    nameFormat,
    welcomeSentence: sentence,
    ignoreZeros,
    guestBill,
    roomStatus,
  });

  async function run(kind: "save" | "test" | "resync" | "token") {
    if (!token) return;
    setBusy(kind);
    setMsg(null);
    try {
      if (kind === "save") {
        const c = await api<PmsConfig>(token, "/api/pms/config", { method: "PUT", body: body() });
        apply(c);
        setMsg({ ok: true, text: c.warning ?? "Saved." });
      } else if (kind === "test") {
        const r = await api<{ ok: boolean; message: string }>(token, "/api/pms/test", { method: "POST", body: body() });
        setMsg({ ok: r.ok, text: r.message });
      } else if (kind === "resync") {
        await api(token, "/api/pms/resync", { method: "POST" });
        setMsg({ ok: true, text: "Resync requested." });
      } else {
        setNewToken((await api<{ token: string }>(token, "/api/pms/webhook/token", { method: "POST" })).token);
        setCopied(false);
        setCfg((c) => (c ? { ...c, webhookTokenSet: true } : c));
      }
      refresh();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  const setF = (p: Partial<FiasCfg>) => setFias((f) => ({ ...f, ...p }));
  const setO = (p: Partial<OhipCfg>) => setOhip((o) => ({ ...o, ...p }));
  const num = (v: string, d: number) => parseInt(v, 10) || d;

  return (
    <div style={{ display: "grid", gap: 16, maxWidth: 1200 }}>
      {manage && <section className="panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">PMS interface</h2>
            <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Connect your property management system for check-ins, check-outs and guest names.</div>
          </div>
        </div>
        <form
          onSubmit={(e) => { e.preventDefault(); run("save"); }}
          style={{ display: "grid", gap: 16, padding: "18px 20px" }}
        >
          {msg && <p className={`notice ${msg.ok ? "notice-ok" : "notice-error"}`} role={msg.ok ? "status" : "alert"} style={{ margin: 0 }}>{msg.text}</p>}
          <label className="field">
            <span>Interface</span>
            <select className="select" value={adapter} onChange={(e) => setAdapter(e.target.value as PmsAdapter)}>
              <option value="manual">Manual</option>
              <option value="fias">Oracle Opera (IFC/FIAS) and other FIAS PMSs</option>
              <option value="ohip">Oracle OHIP</option>
              <option value="webhook">Webhook</option>
              <option value="guestcentric" disabled>GuestCentric — Coming soon</option>
            </select>
          </label>

          {adapter === "fias" && (
            <div className="form-grid">
              <label className="field">
                <span>Mode</span>
                <select className="select" value={fias.mode} onChange={(e) => setF({ mode: e.target.value as FiasCfg["mode"] })}>
                  <option value="connect">Connect to the PMS interface</option>
                  <option value="listen">Listen for the PMS to connect</option>
                </select>
              </label>
              {fias.mode === "connect" && (
                <label className="field">
                  <span>Host</span>
                  <input className="input mono" value={fias.host} onChange={(e) => setF({ host: e.target.value })} placeholder="192.168.1.10" />
                </label>
              )}
              <label className="field">
                <span>Port</span>
                <input className="input mono" type="number" min={1} max={65535} value={port} onChange={(e) => setPort(e.target.value)} placeholder="4000" />
              </label>
              <label className="field">
                <span>Keep-alive (seconds)</span>
                <input className="input mono" type="number" min={5} value={fias.keepAliveSec} onChange={(e) => setF({ keepAliveSec: num(e.target.value, 60) })} />
              </label>
              <label className="field">
                <span>Character set</span>
                <select className="select" value={fias.charset} onChange={(e) => setF({ charset: e.target.value as FiasCfg["charset"] })}>
                  <option value="utf-8">UTF-8</option>
                  <option value="windows-1252">Western European (Windows-1252 / ISO-8859-1)</option>
                </select>
              </label>
            </div>
          )}

          {adapter === "ohip" && (
            <div className="form-grid">
              <label className="field">
                <span>Gateway URL</span>
                <input className="input mono" value={ohip.gatewayUrl} onChange={(e) => setO({ gatewayUrl: e.target.value })} placeholder="https://" />
              </label>
              <label className="field">
                <span>Hotel ID</span>
                <input className="input mono" value={ohip.hotelId} onChange={(e) => setO({ hotelId: e.target.value })} />
              </label>
              <label className="field">
                <span>Client ID</span>
                <input className="input mono" value={ohip.clientId} onChange={(e) => setO({ clientId: e.target.value })} autoComplete="off" />
              </label>
              <label className="field">
                <span>Client secret</span>
                <input className="input mono" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" placeholder={cfg?.clientSecretSet ? "Saved — leave blank to keep" : ""} />
              </label>
              <label className="field">
                <span>Application key</span>
                <input className="input mono" value={ohip.appKey} onChange={(e) => setO({ appKey: e.target.value })} autoComplete="off" />
              </label>
              <label className="field">
                <span>Poll every (seconds)</span>
                <input className="input mono" type="number" min={10} value={ohip.pollSec} onChange={(e) => setO({ pollSec: num(e.target.value, 60) })} />
              </label>
              <label className="field">
                <span>Transaction code for Wi-Fi charges</span>
                <input className="input mono" maxLength={20} value={ohip.transactionCode ?? ""} onChange={(e) => setO({ transactionCode: e.target.value })} />
                <small className="muted">Leave empty if Wi-Fi is never charged to a room.</small>
              </label>
              <label className="field">
                <span>Cashier number</span>
                <input className="input mono" maxLength={20} value={ohip.cashierId ?? ""} onChange={(e) => setO({ cashierId: e.target.value })} />
              </label>
            </div>
          )}

          {adapter === "webhook" && (
            <div style={{ display: "grid", gap: 8 }}>
              <span className="muted" style={{ fontSize: 13 }}>
                Your PMS or middleware posts check-in and check-out events to this system with a bearer token. {cfg?.webhookTokenSet ? "A token is set. Creating a new one replaces it." : "No token yet."}
              </span>
              <div>
                <button type="button" className="btn btn-sm" disabled={busy !== ""} onClick={() => run("token")}>Create token</button>
              </div>
              {newToken && (
                <div className="notice notice-ok" role="status">
                  <div>Copy this token now. It is shown only once.</div>
                  <code className="mono" style={{ wordBreak: "break-all" }}>{newToken}</code>{" "}
                  <button type="button" className="btn btn-sm" onClick={() => navigator.clipboard.writeText(newToken).then(() => setCopied(true)).catch(() => setMsg({ ok: false, text: "Copy failed — select and copy the token" }))}>{copied ? "Copied" : "Copy"}</button>
                </div>
              )}
            </div>
          )}

          <div className="form-grid">
            <label className="field">
              <span>Name format</span>
              <input className="input mono" value={nameFormat} onChange={(e) => setNameFormat(e.target.value)} />
              <span className="muted" style={{ fontSize: 12 }}>Tokens: {"{TITLE} {Title} {title} {First} {FIRST} {Last} {LAST}"}</span>
            </label>
            <label className="field">
              <span>Welcome sentence</span>
              <input className="input" value={sentence} onChange={(e) => setSentence(e.target.value)} />
              <span className="muted" style={{ fontSize: 12 }}>Tokens: {"{Name} {Hotel}"}</span>
            </label>
          </div>
          <div className="muted" style={{ fontSize: 13 }} aria-live="polite">
            Example (guest MR Sam Taylor): <strong>{sampleWelcome(nameFormat, sentence)}</strong>
          </div>
          <label className="toggle">
            <input type="checkbox" checked={ignoreZeros} onChange={(e) => setIgnoreZeros(e.target.checked)} />
            <span>Ignore leading zeros in room numbers (PMS room 0101 matches room 101).</span>
          </label>

          {(adapter === "fias" || adapter === "ohip") && <label className="cx-tick"><input type="checkbox" checked={roomStatus} onChange={(e) => setRoomStatus(e.target.checked)} /><span>Tell the property system when housekeeping marks a room<small className="cx-hint">{adapter === "ohip" ? "Your Oracle application needs the Housekeeping API. A room it refuses is named on this page." : "Your property system’s interface must accept room status. It doesn’t confirm it, so check one room after turning this on."}</small></span></label>}

          {(adapter === "fias" || adapter === "ohip") && <label className="field">
            <span>The bill on the room TV</span>
            <select className="select" value={guestBill} onChange={(e) => setGuestBill(e.target.value as PmsConfig["guestBill"])}>
              <option value="off">Not shown</option>
              <option value="view">Guests can see their bill</option>
              <option value="checkout">Guests can see their bill and check out on their last day</option>
            </select>
            <span className="muted" style={{ fontSize: 12 }}>Anyone in the room can open it. Only TVs set up with a room code show it. {adapter === "fias" ? "Your property system’s interface must allow bill view and remote check-out." : "Check-out works only when nothing is left to pay."}</span>
          </label>}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, alignItems: "center" }}>
            {busy === "test" && adapter === "fias" && fias.mode === "listen" && <span className="muted" style={{ fontSize: 13 }}>Waiting up to 30 seconds for IFC to connect…</span>}
            <button type="button" className="btn btn-sm" disabled={busy !== "" || adapter === "manual" || adapter === "webhook"} onClick={() => run("test")}>{busy === "test" ? "Testing…" : "Test connection"}</button>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy !== "" || !cfg}>{busy === "save" ? "Saving…" : "Save"}</button>
          </div>
        </form>
      </section>}

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Status</h2>
          {manage && <button type="button" className="btn btn-sm" disabled={busy !== "" || !status || status.adapter === "manual" || status.adapter === "webhook"} onClick={() => run("resync")}>Resync now</button>}
        </div>
        <div style={{ padding: "18px 20px", display: "grid", gap: 6, fontSize: 14 }}>
          <span className={`status ${status ? stateClass(status.state) : ""}`}>{status ? status.state : "Loading…"}</span>
          {status?.message && <span className="muted">{status.message}</span>}
          <span className="muted">Last event: {when(status?.lastEventAt ?? null)}</span>
          <span className="muted">Last resync: {when(status?.lastResyncAt ?? null)}</span>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Event log</h2>
          <input className="input" aria-label="Filter by room" placeholder="Filter by room" value={room} onChange={(e) => setRoom(e.target.value)} style={{ maxWidth: 160 }} />
        </div>
        <div className="table-wrap">
          <table className="dtable">
            <thead>
              <tr><th>Time</th><th>Type</th><th>Room</th><th>Guest</th><th>Result</th><th>Note</th></tr>
            </thead>
            <tbody>
              {events.map((ev, i) => (
                <tr key={`${ev.at}-${i}`}>
                  <td>{when(ev.at)}</td>
                  <td className="mono">{ev.type}</td>
                  <td className="mono">{ev.room ?? ""}</td>
                  <td>{ev.guestName ?? ""}</td>
                  <td>{ev.result}</td>
                  <td>{ev.note ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {events.length === 0 && <div className="empty">No events yet.</div>}
        </div>
      </section>
    </div>
  );
}
