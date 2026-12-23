"use client";

import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { Panel } from "../gateway/kit";

type Option = { id: string; title: string; sortOrder: number; isActive: boolean };

export default function RequestOptionsPanel({ token }: { token: string }) {
  const [rows, setRows] = useState<Option[]>();
  const [error, setError] = useState("");
  const [title, setTitle] = useState("");
  const [editing, setEditing] = useState<{ id: string; title: string }>();
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    api<Option[]>(token, "/api/ops/request-options")
      .then(d => { if (live) setRows(d); })
      .catch(e => { if (live) setError((e as Error).message); });
    return () => { live = false; };
  }, [token, revision]);

  async function run(...calls: [string, { method: string; body?: unknown }][]) {
    setBusy(true);
    setError("");
    try {
      for (const [path, init] of calls) await api(token, path, init);
      return true;
    } catch (e) { setError((e as Error).message); return false; }
    finally { setBusy(false); refresh(v => v + 1); } // reload even on failure so a half-done reorder shows
  }
  const one = (id: string) => "/api/ops/request-options/" + encodeURIComponent(id);
  const move = (i: number, by: number) => {
    const a = rows![i], b = rows![i + by];
    // swap sortOrder; if equal, nudge so the swap still changes the order
    const [x, y] = a.sortOrder === b.sortOrder ? [b.sortOrder + by, b.sortOrder] : [b.sortOrder, a.sortOrder];
    return run([one(a.id), { method: "PUT", body: { sortOrder: x } }], [one(b.id), { method: "PUT", body: { sortOrder: y } }]);
  };
  return <Panel title="Your list" note="Guests see these on the room iPad and TV, in this order.">
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {!rows && !error && <div className="empty">Loading requests…</div>}
    {rows && !rows.length && <div className="empty">No requests yet.</div>}
    {!!rows?.length && <div className="table-wrap"><table className="dtable">
      <thead><tr><th>Request</th><th>Shown to guests</th><th aria-label="Actions" /></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={r.id} style={{ cursor: "default" }}>
        <td>{editing?.id === r.id
          ? <form style={{ display: "flex", gap: 8 }} onSubmit={async e => {
            e.preventDefault();
            if (await run([one(r.id), { method: "PUT", body: { title: editing.title.trim() } }])) setEditing(undefined);
          }}>
            <input className="input" aria-label="Request name" maxLength={60} value={editing.title} onChange={e => setEditing({ id: r.id, title: e.target.value })} />
            <button className="btn btn-sm" disabled={busy || !editing.title.trim()}>Save</button>
            <button type="button" className="btn btn-sm" onClick={() => setEditing(undefined)}>Cancel</button>
          </form>
          : <strong>{r.title}</strong>}</td>
        <td><label className="toggle"><input type="checkbox" checked={r.isActive} disabled={busy}
          onChange={e => run([one(r.id), { method: "PUT", body: { isActive: e.target.checked } }])} /><span>{r.isActive ? "On" : "Off"}</span></label></td>
        <td style={{ whiteSpace: "nowrap" }}>
          <button className="btn btn-sm" aria-label={"Move " + r.title + " up"} disabled={busy || i === 0} onClick={() => move(i, -1)}>Up</button>{" "}
          <button className="btn btn-sm" aria-label={"Move " + r.title + " down"} disabled={busy || i === rows.length - 1} onClick={() => move(i, 1)}>Down</button>{" "}
          <button className="btn btn-sm" disabled={busy} onClick={() => setEditing({ id: r.id, title: r.title })}>Rename</button>{" "}
          <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => { if (confirm("Delete \"" + r.title + "\"?")) void run([one(r.id), { method: "DELETE" }]); }}>Delete</button>
        </td>
      </tr>)}</tbody>
    </table></div>}
    <form className="cx-room cx-sub" onSubmit={async e => {
      e.preventDefault();
      if (await run(["/api/ops/request-options", { method: "POST", body: { title: title.trim() } }])) setTitle("");
    }}>
      <input className="input" aria-label="New request" placeholder="New request" maxLength={60} value={title} onChange={e => setTitle(e.target.value)} />
      <button className="btn btn-sm" disabled={busy || !title.trim()}>Add request</button>
    </form>
  </Panel>;
}
