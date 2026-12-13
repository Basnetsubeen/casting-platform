"use client";

import { useEffect, useState } from "react";
import { api } from "../../lib/api";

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
  return <section>
    <h2>Guest requests</h2>
    <p>The requests guests can send from the room iPad and TV, in this order.</p>
    {error && <p role="alert">{error}</p>}
    {!rows && !error && <p>Loading requests…</p>}
    {rows && !rows.length && <p>No requests yet.</p>}
    {!!rows?.length && <table style={{ width: "100%" }}>
      <thead><tr><th>Request</th><th>Shown to guests</th><th /></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={r.id}>
        <td>{editing?.id === r.id
          ? <form style={{ display: "flex", gap: 8 }} onSubmit={async e => {
            e.preventDefault();
            if (await run([one(r.id), { method: "PUT", body: { title: editing.title.trim() } }])) setEditing(undefined);
          }}>
            <input className="input" aria-label="Request name" maxLength={60} value={editing.title} onChange={e => setEditing({ id: r.id, title: e.target.value })} />
            <button className="btn" disabled={busy || !editing.title.trim()}>Save</button>
            <button type="button" className="btn" onClick={() => setEditing(undefined)}>Cancel</button>
          </form>
          : <strong>{r.title}</strong>}</td>
        <td><label><input type="checkbox" checked={r.isActive} disabled={busy}
          onChange={e => run([one(r.id), { method: "PUT", body: { isActive: e.target.checked } }])} /> {r.isActive ? "On" : "Off"}</label></td>
        <td style={{ whiteSpace: "nowrap" }}>
          <button className="btn" aria-label={"Move " + r.title + " up"} disabled={busy || i === 0} onClick={() => move(i, -1)}>Up</button>{" "}
          <button className="btn" aria-label={"Move " + r.title + " down"} disabled={busy || i === rows.length - 1} onClick={() => move(i, 1)}>Down</button>{" "}
          <button className="btn" disabled={busy} onClick={() => setEditing({ id: r.id, title: r.title })}>Rename</button>{" "}
          <button className="btn" disabled={busy} onClick={() => { if (confirm("Delete \"" + r.title + "\"?")) void run([one(r.id), { method: "DELETE" }]); }}>Delete</button>
        </td>
      </tr>)}</tbody>
    </table>}
    <form style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 16 }} onSubmit={async e => {
      e.preventDefault();
      if (await run(["/api/ops/request-options", { method: "POST", body: { title: title.trim() } }])) setTitle("");
    }}>
      <input className="input" aria-label="New request" placeholder="New request" maxLength={60} value={title} onChange={e => setTitle(e.target.value)} />
      <button className="btn" disabled={busy || !title.trim()}>Add request</button>
    </form>
  </section>;
}
