"use client";

import { useEffect, useMemo, useState } from "react";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { api } from "./UsersPanel";

type AuditRow = { id: string; at: string; username: string; method: string; route: string; target: string | null; status: number };

const LABEL: Record<string, string> = {
  "/api/auth/login": "Sign-in",
  "/api/auth/password": "Changed own password",
};

export default function AuditPanel() {
  const { token } = useCmsAuth();
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [who, setWho] = useState("");

  useEffect(() => {
    if (!token) return;
    api<AuditRow[]>(token, "/api/audit?limit=500").then(setRows, (e) => setError((e as Error).message));
  }, [token]);

  const users = useMemo(() => [...new Set((rows ?? []).map((r) => r.username))].sort(), [rows]);
  const shown = (rows ?? []).filter((r) => !who || r.username === who);

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Audit log</h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Sign-ins and every change made through the console</div>
        </div>
        <select className="select" aria-label="Filter by user" value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">All users</option>
          {users.map((u) => (
            <option key={u} value={u}>{u}</option>
          ))}
        </select>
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
                <td>
                  {LABEL[r.route] ?? (
                    <>
                      <span className="mono">{r.method}</span> <span className="mono muted">{r.target ?? r.route}</span>
                    </>
                  )}
                </td>
                <td>
                  <span className={`status ${r.status < 400 ? "status-online" : "status-offline"}`}>
                    {r.status < 400 ? "OK" : r.route === "/api/auth/login" ? "Refused" : `Failed (${r.status})`}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows && shown.length === 0 && <div className="empty">Nothing recorded yet.</div>}
        {!rows && !error && <div className="empty">Loading…</div>}
      </div>
    </section>
  );
}
