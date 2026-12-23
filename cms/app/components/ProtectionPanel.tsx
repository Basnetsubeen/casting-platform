"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";

type Protection = {
  blocked: { address: string; reason: "trap" | "staff" | "flood"; until: string }[];
  day: Record<"trap" | "staff" | "flood", number>;
  sample: { login: number | null; blocked?: number | null; changed?: number | null; suspicious?: number | null; firewall: "drop" | "changed" | "unknown" };
  weakKey: boolean;
  consoleOnly: boolean;
};
const reasons = { trap: "Scanned for weaknesses", staff: "Tried to open staff controls", flood: "Sent too many requests" };
const count = (n?: number | null) => n ?? "Not measured";

export default function ProtectionPanel({ token }: { token: string }) {
  const [data, setData] = useState<Protection | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const load = useCallback(() => api<Protection>(token, "/api/ops/protection")
    .then(d => { setData(d); setError(""); })
    .catch(() => { setData(null); setError("Could not load protection status."); }), [token]);
  useEffect(() => {
    void load();
    const timer = setInterval(load, 30000);
    return () => clearInterval(timer);
  }, [load]);
  async function unblock(address: string) {
    setBusy(address);
    try {
      await api(token, "/api/ops/protection/unblock", { method: "POST", body: { address } });
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not unblock this device."); }
    finally { setBusy(""); }
  }
  const s = data?.sample;
  return <section className="panel">
    <div className="panel-head"><div>
      <h2 className="panel-title">Protection</h2>
      <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Devices that attack this system are blocked for 15 minutes.</div>
    </div></div>
    <div style={{ padding: 16, display: "grid", gap: 16 }}>
      {error && <p className="notice notice-error" role="alert" style={{ margin: 0 }}>{error}</p>}
      {!data && !error && <p className="muted" style={{ margin: 0 }}>Loading…</p>}
      {data?.weakKey && <p className="notice notice-error" role="alert" style={{ margin: 0 }}>The sign-in key is missing, short or still the example value. Set JWT_SECRET to a random value of at least 32 characters.</p>}
      {data && s && <>
        <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12, margin: 0 }}>
          {Object.entries({
            "Blocks in 24 hours": data.day.trap + data.day.staff + data.day.flood,
            "Failed sign-ins, 5 minutes": count(s.login),
            "Changed system files": count(s.changed),
            "Suspicious programs": count(s.suspicious),
            "Firewall": s.firewall === "drop" ? "Blocking by default" : s.firewall === "changed" ? "Changed" : "Not measured",
            "Staff controls": data.consoleOnly ? "Console only" : "Closed to guest Wi-Fi",
          }).map(([name, value]) => <div key={name}>
            <dt className="muted" style={{ fontSize: 13 }}>{name}</dt><dd style={{ margin: 0, fontWeight: 600 }}>{value}</dd></div>)}
        </dl>
        {!data.blocked.length ? <p className="muted" style={{ margin: 0 }}>No devices are blocked now.</p> :
          <div className="table-wrap"><table className="dtable">
            <thead><tr><th>Address</th><th>Reason</th><th>Blocked until</th><th><span className="visually-hidden">Action</span></th></tr></thead>
            <tbody>{data.blocked.map(b => <tr key={b.address}>
              <td className="mono">{b.address}</td><td>{reasons[b.reason]}</td>
              <td>{new Date(b.until).toLocaleTimeString([], { timeStyle: "short" })}</td>
              <td><button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => unblock(b.address)} aria-label={"Unblock " + b.address}>
                {busy === b.address ? "Unblocking…" : "Unblock"}</button></td>
            </tr>)}</tbody>
          </table></div>}
      </>}
    </div>
  </section>;
}
