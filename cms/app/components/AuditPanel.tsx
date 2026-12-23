"use client";

import { useEffect, useMemo, useState } from "react";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { api } from "../lib/api";
import { describeChange } from "../lib/audit";

type AuditRow = { id: string; at: string; username: string; method: string; route: string; target: string | null; status: number };

export default function AuditPanel() {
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

  return (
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
        </select></div>
      </div>
      {error && <p className="notice notice-error" style={{ margin: 16 }}>{error}</p>}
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
                <td className="mono muted">{new Date(r.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" })}</td>
                <td className="mono">{r.username}</td>
                <td>{describeChange(r.method, r.route, r.target) ?? <span className="mono muted">{r.method} {r.target ?? r.route}</span>}</td>
                <td>
                  <span className={`status ${r.status < 400 ? "status-online" : "status-offline"}`}>
                    {r.status < 400 ? "OK" : r.route === "/api/auth/login" ? "Refused" : `Failed (${r.status})`}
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
  );
}
