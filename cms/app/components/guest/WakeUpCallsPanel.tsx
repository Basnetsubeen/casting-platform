"use client";

import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";

type Row = { room: string; at: string; setBy: string; snoozedUntil: string | null; state: string };

export default function WakeUpCallsPanel({ token }: { token: string }) {
  const { can } = useCmsAuth();
  const [data, setData] = useState<{ upcoming: Row[]; missed: Row[] }>();
  const [error, setError] = useState("");
  const [room, setRoom] = useState("");
  const [at, setAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () => api<{ upcoming: Row[]; missed: Row[] }>(token, "/api/ops/wake-ups")
      .then(d => { if (live) { setData(d); setError(""); } })
      .catch(e => { if (live) setError((e as Error).message); });
    void load();
    const timer = setInterval(load, 30_000);
    return () => { live = false; clearInterval(timer); };
  }, [token, revision]);

  async function run(path: string, init: { method: string; body?: unknown }) {
    setBusy(true);
    setError("");
    try { await api(token, path, init); refresh(v => v + 1); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const base = (r: string) => "/api/ops/rooms/" + encodeURIComponent(r) + "/wake-up";
  const when = (iso: string) => new Date(iso).toLocaleString();
  const manage = can("guests.manage");
  return <section>
    <h2>Wake-up calls</h2>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p>Loading wake-up calls…</p>}
    {data && <>
      <h3>Missed</h3>
      {!data.missed.length && <p>No missed calls.</p>}
      {data.missed.map(r => <div key={r.room} className="notice notice-error" role="alert">
        <strong>Room {r.room}</strong> · {when(r.at)} · <strong>Not answered — call the room</strong>
        {manage && <>{" "}<button className="btn" disabled={busy} onClick={() => run(base(r.room) + "/handled", { method: "POST" })}>Handled</button></>}
      </div>)}
      <h3>Upcoming</h3>
      {!data.upcoming.length && <p>No upcoming calls.</p>}
      {!!data.upcoming.length && <table style={{ width: "100%" }}>
        <thead><tr><th>Room</th><th>Time</th><th>Set by</th><th>Status</th>{manage && <th />}</tr></thead>
        <tbody>{data.upcoming.map(r => <tr key={r.room}>
          <td><strong>{r.room}</strong></td><td>{when(r.at)}</td><td>{r.setBy}</td>
          <td>{r.state === "ringing" ? "Ringing" : r.snoozedUntil ? "Snoozed until " + new Date(r.snoozedUntil).toLocaleTimeString() : "Scheduled"}</td>
          {manage && <td><button className="btn" disabled={busy} onClick={() => run(base(r.room), { method: "PUT", body: { at: null } })}>Clear</button></td>}
        </tr>)}</tbody>
      </table>}
    </>}
    {manage && <form style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 16 }} onSubmit={e => {
      e.preventDefault();
      void run(base(room.trim()), { method: "PUT", body: { at: new Date(at).toISOString() } });
    }}>
      <input className="input" aria-label="Room" placeholder="Room" value={room} onChange={e => setRoom(e.target.value)} />
      <input className="input" type="datetime-local" aria-label="Wake-up time" value={at} onChange={e => setAt(e.target.value)} />
      <button className="btn" disabled={busy || !room.trim() || !at}>Set call</button>
    </form>}
  </section>;
}
