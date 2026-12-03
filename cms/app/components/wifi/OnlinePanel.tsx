"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import Drawer from "../Drawer";
import { bytes, mbps, toKbps, when, type SessionRow } from "./shared";

/** Operations → Guest Wi-Fi → Online devices: who is on the guest network now. */
export default function OnlinePanel() {
  const { token } = useCmsAuth();
  const [rows, setRows] = useState<SessionRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<SessionRow | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const list = await api<SessionRow[]>(token, "/api/wifi/sessions?active=1");
      setRows(list);
      setSelected((cur) => (cur ? list.find((s) => s.id === cur.id) ?? null : null));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [token]);

  useEffect(() => {
    load();
    const id = setInterval(load, 15_000);
    return () => clearInterval(id);
  }, [load]);

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Online devices</h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
            {rows ? `${rows.length} ${rows.length === 1 ? "device" : "devices"} on guest Wi-Fi · updates every 15 seconds` : "Devices on guest Wi-Fi"}
          </div>
        </div>
      </div>
      {error && <p className="notice notice-error" style={{ margin: 16 }}>{error}</p>}
      <div className="table-wrap">
        <table className="dtable">
          <thead>
            <tr>
              <th>Device</th>
              <th>Address</th>
              <th>Signed in with</th>
              <th>Speed</th>
              <th style={{ textAlign: "right" }}>Used</th>
              <th>Until</th>
            </tr>
          </thead>
          <tbody>
            {(rows ?? []).map((s) => (
              <tr key={s.id} onClick={() => setSelected(s)}>
                <td className="mono">{s.mac}</td>
                <td className="mono muted">{s.ip}</td>
                <td>
                  {s.planName}
                  <span className="muted"> · {s.code ? <span className="mono">{s.code}</span> : "terms"}</span>
                </td>
                <td className="mono muted">{mbps(s.downKbps)} / {mbps(s.upKbps)}</td>
                <td className="mono" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{bytes(s.bytesDown + s.bytesUp)}</td>
                <td className="muted">{when(s.expiresAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows && rows.length === 0 && <div className="empty">No devices online.</div>}
        {!rows && !error && <div className="empty">Loading…</div>}
      </div>
      {selected && token && <SessionDrawer key={selected.id} token={token} session={selected} onClose={() => setSelected(null)} onChanged={load} />}
    </section>
  );
}

function SessionDrawer({ token, session, onClose, onChanged }: { token: string; session: SessionRow; onClose: () => void; onChanged: () => void }) {
  const [down, setDown] = useState(String(session.downKbps / 1000));
  const [up, setUp] = useState(String(session.upKbps / 1000));
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(label: string, fn: () => Promise<unknown>, close = false) {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      onChanged();
      if (close) onClose();
      else setMessage({ ok: true, text: label });
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer title={session.mac} onClose={onClose}>
      {message && <p className={`notice ${message.ok ? "notice-ok" : "notice-error"}`} role="status">{message.text}</p>}
      <dl className="facts" style={{ marginBottom: 24 }}>
        <dt>Address</dt>
        <dd className="mono">{session.ip}</dd>
        <dt>Plan</dt>
        <dd>{session.planName}</dd>
        <dt>Signed in with</dt>
        <dd>{session.code ? <span className="mono">{session.code}</span> : "Accepted the terms"}</dd>
        <dt>Since</dt>
        <dd>{when(session.startedAt)}</dd>
        <dt>Until</dt>
        <dd>{when(session.expiresAt)}</dd>
        <dt>Downloaded</dt>
        <dd className="mono">{bytes(session.bytesDown)}</dd>
        <dt>Uploaded</dt>
        <dd className="mono">{bytes(session.bytesUp)}</dd>
      </dl>

      <h3 style={{ margin: "0 0 12px", fontSize: 14, fontWeight: 600 }}>Speed for this device</h3>
      <form
        style={{ display: "flex", gap: 8, alignItems: "flex-end", marginBottom: 32 }}
        onSubmit={(e) => {
          e.preventDefault();
          run("Speed changed.", () => api(token, `/api/wifi/sessions/${session.id}`, { method: "PATCH", body: { downKbps: toKbps(down), upKbps: toKbps(up) } }));
        }}
      >
        <label className="field" style={{ flex: 1 }}>
          <span>Down (Mbps)</span>
          <input className="input mono" type="number" required min={0.1} step={0.1} value={down} onChange={(e) => setDown(e.target.value)} />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span>Up (Mbps)</span>
          <input className="input mono" type="number" required min={0.1} step={0.1} value={up} onChange={(e) => setUp(e.target.value)} />
        </label>
        <button type="submit" className="btn btn-sm" disabled={busy}>Apply</button>
      </form>

      <button
        type="button"
        className="btn btn-sm btn-danger"
        disabled={busy}
        onClick={() => {
          if (window.confirm("Disconnect this device? It goes back to the sign-in page and can sign in again.")) {
            run("", () => api(token, `/api/wifi/sessions/${session.id}/disconnect`, { method: "POST" }), true);
          }
        }}
      >
        Disconnect
      </button>
    </Drawer>
  );
}
