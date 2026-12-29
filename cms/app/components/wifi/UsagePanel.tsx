"use client";

import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { bytes } from "./shared";

type Usage = {
  days: { day: string; bytesDown: number; bytesUp: number; devices: number }[];
  codes: { codeId: string; code: string; bytesDown: number; bytesUp: number }[];
  topDevices: { mac: string; bytesDown: number; bytesUp: number }[];
};

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return isoDay(d);
};

/** Guest gateway → Usage: traffic by day, code and device (kept 90 days). */
export default function UsagePanel() {
  const { token } = useCmsAuth();
  const [from, setFrom] = useState(daysAgo(6));
  const [to, setTo] = useState(daysAgo(0));
  const [usage, setUsage] = useState<Usage | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setUsage(null);
    setError(null);
    if (!token || !from || !to) return;
    if (from > to) {
      setError("Choose an end date on or after the start date.");
      return;
    }
    api<Usage>(token, `/api/wifi/usage?from=${from}&to=${to}`).then(
      (u) => {
        if (current) setUsage(u);
        setError(null);
      },
      (e) => { if (current) setError((e as Error).message); },
    );
    return () => { current = false; };
  }, [token, from, to]);

  const max = Math.max(1, ...(usage?.days ?? []).map((d) => d.bytesDown + d.bytesUp));
  const total = (usage?.days ?? []).reduce((s, d) => s + d.bytesDown + d.bytesUp, 0);

  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <div>
            <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>{usage ? `${bytes(total)} in this range, kept for 90 days` : "Kept for 90 days"}</div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input className="input" type="date" aria-label="From" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
            <span className="muted">to</span>
            <input className="input" type="date" aria-label="To" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>
        {error && <p className="notice notice-error" style={{ margin: 16 }}>{error}</p>}
        <div className="table-wrap">
          <table className="dtable">
            <thead>
              <tr>
                <th>Day</th>
                <th style={{ width: "40%" }}>Traffic</th>
                <th style={{ textAlign: "right" }}>Down</th>
                <th style={{ textAlign: "right" }}>Up</th>
                <th style={{ textAlign: "right" }}>Devices</th>
              </tr>
            </thead>
            <tbody>
              {(usage?.days ?? []).map((d) => (
                <tr key={d.day} style={{ cursor: "default" }}>
                  <td>{new Date(`${d.day}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}</td>
                  <td>
                    <div style={{ height: 6, borderRadius: 3, background: "var(--accent)", width: `${((d.bytesDown + d.bytesUp) / max) * 100}%`, minWidth: 2 }} />
                  </td>
                  <td className="mono" style={{ textAlign: "right" }}>{bytes(d.bytesDown)}</td>
                  <td className="mono muted" style={{ textAlign: "right" }}>{bytes(d.bytesUp)}</td>
                  <td className="mono" style={{ textAlign: "right" }}>{d.devices}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {usage && usage.days.length === 0 && <div className="empty">No traffic recorded in this range.</div>}
          {!usage && !error && <div className="empty">Loading…</div>}
        </div>
      </section>

      {usage && (usage.codes.length > 0 || usage.topDevices.length > 0) && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16, marginTop: 16 }}>
          <TopList title="Top codes" rows={usage.codes.map((c) => ({ key: c.codeId, label: c.code, total: c.bytesDown + c.bytesUp }))} />
          <TopList title="Top devices" rows={usage.topDevices.map((d) => ({ key: d.mac, label: d.mac, total: d.bytesDown + d.bytesUp }))} />
        </div>
      )}
    </>
  );
}

function TopList({ title, rows }: { title: string; rows: { key: string; label: string; total: number }[] }) {
  return (
    <section className="panel">
      <div className="panel-head">
        <h3 className="panel-title" style={{ fontSize: 15 }}>{title}</h3>
      </div>
      <table className="dtable">
        <tbody>
          {rows.slice(0, 10).map((r) => (
            <tr key={r.key} style={{ cursor: "default" }}>
              <td className="mono">{r.label}</td>
              <td className="mono" style={{ textAlign: "right" }}>{bytes(r.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <div className="empty">None.</div>}
    </section>
  );
}
