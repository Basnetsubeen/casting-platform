"use client";

import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useCmsAuth } from "../providers/CmsAuthProvider";

type Room = {
  roomNumber: string;
  tablet: { lastSeen: string | null; codeUntil: string | null; privacy: boolean; wakeAt: string | null } | null;
  requests: { id: string; title: string; createdAt: string }[];
};

export default function RoomTablets({ token }: { token: string }) {
  const { can } = useCmsAuth();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [code, setCode] = useState<{ room: string; code: string; codeUntil: string }>();
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    async function load() {
      try {
        const data = await api<Room[]>(token, "/api/ops/tablets");
        if (!live) return;
        setRooms(data);
        setCode(c => data.some(r => r.roomNumber === c?.room && r.tablet?.codeUntil === c.codeUntil
          && Date.parse(c.codeUntil) > Date.now()) ? c : undefined);
      } catch { if (live) setError("Room status unavailable. Refresh to try again."); }
    }
    void load();
    const timer = setInterval(load, 8000);
    return () => { live = false; clearInterval(timer); };
  }, [token, revision]);

  async function send(room: string, operation: "code" | "revoke" | "complete", id?: string) {
    if (operation === "revoke" && !confirm("Disconnect the iPad in room " + room + " and clear its alarm?")) return;
    setBusy(true);
    setError("");
    try {
      const path = "/api/ops/tablets/" + encodeURIComponent(room);
      if (operation === "code") {
        const result = await api<{ code: string; codeUntil: string }>(token, path + "/code", { method: "POST" });
        setCode({ ...result, room });
      } else if (operation === "revoke") await api(token, path, { method: "DELETE" });
      else await api(token, "/api/ops/room-requests/" + id + "/complete", { method: "POST" });
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); refresh(v => v + 1); }
  }
  return <section>
    <h2>Room iPads</h2>
    {can("tablets.manage") && <p>Enter a one-time code in the hotel app at <strong>/tablet</strong>. Enrolling a replacement disconnects the previous iPad.</p>}
    {code && <div className="notice" role="status">Room {code.room} · <strong style={{ letterSpacing: 3 }}>{code.code}</strong> · Expires at {new Date(code.codeUntil).toLocaleTimeString()} <button className="btn" onClick={() => setCode(undefined)}>Hide code</button></div>}
    {error && <p role="alert">{error}</p>}
    <input className="input" type="search" aria-label="Find room" placeholder="Find room" value={query} onChange={e => setQuery(e.target.value)} />
    <div style={{ overflowX: "auto" }}><table style={{ width: "100%", marginTop: 20 }}>
      <thead><tr><th>Room</th><th>iPad</th><th>Guest requests</th>{can("tablets.manage") && <th>Enrollment</th>}</tr></thead>
      <tbody>{rooms.filter(r => r.roomNumber.includes(query)).sort((a,b) => b.requests.length - a.requests.length).map(({roomNumber, tablet, requests}) =>
        <tr key={roomNumber}>
          <td><strong>{roomNumber}</strong>{tablet?.privacy && <p>Do not disturb</p>}</td>
          <td>{tablet?.lastSeen ? Date.now() - Date.parse(tablet.lastSeen) < 100000 ? "Online" : "Last seen " + new Date(tablet.lastSeen).toLocaleString() : "Unassigned"}</td>
          <td>{requests.map(r => <p key={r.id}>{r.title} · {new Date(r.createdAt).toLocaleTimeString()} <button className="btn" disabled={busy} onClick={() => send(roomNumber, "complete", r.id)}>Complete</button></p>)}</td>
          {can("tablets.manage") && <td><button className="btn" disabled={busy} onClick={() => send(roomNumber, "code")}>Get setup code</button>{" "}
            {(tablet?.lastSeen || tablet?.codeUntil) && <button className="btn" disabled={busy} onClick={() => send(roomNumber, "revoke")}>Revoke</button>}</td>}
        </tr>)}</tbody>
    </table></div>
    {!rooms.length && <p>Add an active room under Guests and rooms to begin.</p>}
  </section>;
}
