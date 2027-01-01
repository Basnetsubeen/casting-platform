"use client";

import { useEffect, useMemo, useState } from "react";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { backendUrl } from "../lib/cms-config";
import { api } from "../lib/api";
import { describeChange } from "../lib/audit";
import { perDay, tally } from "../lib/report";
import { Columns, Ranked } from "./charts";
import RecordKeeping from "./RecordKeeping";
import Report, { Chart } from "./Report";

type AuditRow = { id: string; at: string; username: string; method: string; route: string; target: string | null; status: number };

function Export({ token }: { token: string }) {
  const utc = (date: number) => new Date(date).toISOString().slice(0, 16);
  const [from, start] = useState(() => utc(Date.now() - 86400000));
  const [until, end] = useState(() => utc(Date.now() + 60000));
  const [busy, lock] = useState(false), [result, notify] = useState("");
  const [forward, report] = useState("Checking automatic forwarding…");
  useEffect(() => {
    const check = () => api<{state:string; oldestPending?:string}>(token, "/api/fleet/audit/forwarding")
      .then(s => report(s.state === "enabled" ? s.oldestPending ? "Oldest pending event · " + new Date(s.oldestPending).toLocaleString() : "Forwarding enabled · no pending events"
        : s.state === "off" ? "Automatic forwarding is off." : "Check the collector settings on the fleet host."),
        () => report("Forwarding status unavailable."));
    void check();
    const timer = setInterval(check, 30000);
    return () => clearInterval(timer);
  }, [token]);
  return <details style={{ padding: 16 }}>
    <summary>Export audit records</summary>
    <p>{forward}</p>
    <p>All accounts in the selected UTC interval, up to 10,000 events. The end time is exclusive. Table filters only affect the list below.</p>
    <form className="cx-buttons" onSubmit={async e => {
      e.preventDefault(); lock(true); notify("");
      try {
        const response = await fetch(backendUrl + "/api/fleet/audit/export", {
          method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify({ from: new Date(from + "Z").toISOString(), until: new Date(until + "Z").toISOString() }),
        });
        if (!response.ok) throw Error((await response.json()).message ?? "Export failed.");
        const blob = await response.blob(), digest = response.headers.get("X-Audit-SHA256");
        if (!digest) throw Error("Missing audit checksum.");
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob); a.download = "aurora-audit-" + from.slice(0, 10) + ".ndjson";
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        notify(response.headers.get("X-Audit-Count") + " events · SHA-256 " + digest);
      } catch (e) { notify((e as Error).message); }
      finally { lock(false); }
    }}>
      <label>From <input type="datetime-local" required className="input" value={from} onChange={e => start(e.target.value)} /></label>
      <label>Until <input type="datetime-local" required className="input" value={until} onChange={e => end(e.target.value)} /></label>
      <button className="btn btn-primary" disabled={busy}>{busy ? "Preparing…" : "Download NDJSON"}</button>
    </form>
    <p role="status" style={{ overflowWrap: "anywhere" }}>{result}</p>
  </details>;
}

export default function AuditPanel({ fleet = false }: { fleet?: boolean }) {
  const { token } = useCmsAuth();
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [who, setWho] = useState(""), [find, setFind] = useState("");

  useEffect(() => {
    if (!token) return;
    api<AuditRow[]>(token, "/api/audit?limit=500").then(setRows, (e) => setError((e as Error).message));
  }, [token]);

  const users = useMemo(() => [...new Set((rows ?? []).map((r) => r.username))].sort(), [rows]);
  const shown = (rows ?? []).filter((r) => (!who || r.username === who) && (describeChange(r.method, r.route, r.target) ?? r.route).toLowerCase().includes(find.trim().toLowerCase()));

  const result = (r: AuditRow) => (r.status < 400 ? "OK" : r.route === "/api/auth/login" ? "Refused" : `Failed (${r.status})`);
  const stamp = (at: string) => new Date(at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return (
    <>
    {!fleet && <RecordKeeping />}
    <section className="panel">
      <div className="panel-head">
        <div>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Sign-ins and every change made through the console</div>
        </div>
        <div className="cx-buttons"><input className="input" type="search" aria-label="Find a change" placeholder="Find a change" value={find} onChange={(e) => setFind(e.target.value)} />
        <select className="select" aria-label="Filter by user" value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">All users</option>
          {users.map((u) => (
            <option key={u} value={u}>{u}</option>
          ))}
        </select>
        <Report title="Change history" disabled={!shown.length} sub={shown.length ? `${shown.length.toLocaleString()} records, ${stamp(shown[shown.length - 1].at)} to ${stamp(shown[0].at)}${who ? `, by ${who}` : ""}` : undefined}>{() => <>
          <div className="mr-charts">
            <Columns title="Records each day" rows={perDay(shown.map((r) => +new Date(r.at)))} />
            <Chart title="By user"><Ranked rows={tally(shown.map((r) => r.username))} unit={["record", "records"]} empty="" /></Chart>
            <Chart title="What was done"><Ranked rows={tally(shown.map((r) => describeChange(r.method, r.route, r.target) ?? "Other changes"))} unit={["time", "times"]} empty="" /></Chart>
            <Chart title="Results"><Ranked rows={tally(shown.map(result))} unit={["record", "records"]} empty="" /></Chart>
          </div>
          <div className="table-wrap"><table className="dtable"><thead><tr><th>Time</th><th>User</th><th>Action</th><th>Result</th></tr></thead><tbody>{shown.map((r) => <tr key={r.id} style={{ cursor: "default" }}><td>{stamp(r.at)}</td><td>{r.username}</td><td>{describeChange(r.method, r.route, r.target) ?? `${r.method} ${r.target ?? r.route}`}</td><td>{result(r)}</td></tr>)}</tbody></table></div></>}</Report></div>
      </div>
      {error && <p className="notice notice-error" style={{ margin: 16 }}>{error}</p>}
      {fleet && token && <Export token={token} />}
      <div className="table-wrap">
        <table className="dtable">
          <thead>
            <tr>
              <th>Time</th>
              <th>User</th>
              <th>Action</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} style={{ cursor: "default" }}>
                <td className="mono muted">{stamp(r.at)}</td>
                <td className="mono">{r.username}</td>
                <td>{describeChange(r.method, r.route, r.target) ?? <span className="mono muted">{r.method} {r.target ?? r.route}</span>}</td>
                <td>
                  <span className={`status ${r.status < 400 ? "status-online" : "status-offline"}`}>
                    {result(r)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows && shown.length === 0 && <div className="empty">{rows.length ? "Nothing matches." : "Nothing recorded yet."}</div>}
        {!rows && !error && <div className="empty">Loading…</div>}
      </div>
    </section>
    </>
  );
}
