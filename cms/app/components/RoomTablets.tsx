"use client";

import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import MessageDialog from "./guest/MessageDialog";

type Room = {
  roomNumber: string;
  tablet: { lastSeen: string | null; codeUntil: string | null; privacy: boolean; wakeAt: string | null } | null;
  tvs: { id: string; label: string; pairedAt: string | null; lastSeen: string | null; pending: boolean; speedMbps?: number | null; speedAt?: string | null }[];
  requests: { id: string; title: string; note?: string | null; createdAt: string }[];
};

export default function RoomTablets({ token }: { token: string }) {
  const { can } = useCmsAuth();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [answer, setAnswer] = useState<string | null>(null);
  const [code, setCode] = useState<{ room: string; code: string; codeUntil: string }>();
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All rooms");
  const [lastSync, setLastSync] = useState<number>();
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    let loading = false;
    async function load() {
      if (loading) return;
      loading = true;
      try {
        const data = await api<Room[]>(token, "/api/ops/tablets");
        if (!live) return;
        setRooms(data);
        setLastSync(Date.now());
        setStale(false);
        setCode(c => data.some(r => r.roomNumber === c?.room && r.tablet?.codeUntil === c.codeUntil
          && Date.parse(c.codeUntil) > Date.now()) ? c : undefined);
      } catch { if (live) setStale(true); }
      finally { loading = false; }
    }
    void load();
    const timer = setInterval(load, 8000);
    return () => { live = false; clearInterval(timer); };
  }, [token, revision]);

  const [tvCode, setTvCode] = useState<{ room: string; code: string; codeUntil: string }>();
  useEffect(() => {
    if (!tvCode) return;
    const t = setTimeout(() => setTvCode(undefined), Math.max(0, Date.parse(tvCode.codeUntil) - Date.now()));
    return () => clearTimeout(t);
  }, [tvCode]);
  async function pairTv(room: string) {
    const label = prompt("Name this TV (for example Bedroom)")?.trim();
    if (!label) return;
    setBusy(true);
    setError("");
    try {
      const r = await api<{ code: string; codeUntil: string }>(token, "/api/ops/rooms/" + encodeURIComponent(room) + "/tvs", { method: "POST", body: { label: label.slice(0, 40) } });
      setTvCode({ ...r, room });
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); refresh(v => v + 1); }
  }
  async function removeTv(id: string, label: string) {
    if (!confirm("Remove TV " + label + "?")) return;
    setBusy(true);
    setError("");
    try { await api(token, "/api/ops/room-tvs/" + id, { method: "DELETE" }); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); refresh(v => v + 1); }
  }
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
  const now = Date.now();
  function status(room: Room) {
    const seen = room.tablet?.lastSeen;
    if (!seen) return "Unassigned";
    return now - Date.parse(seen) < 100_000 ? "Online" : "Overdue";
  }
  const groups = ["All rooms", "Open requests", "Overdue", "Online", "Unassigned"];
  const matches = (room: Room, group: string) => group === "All rooms" ||
    (group === "Open requests" ? room.requests.length > 0 : status(room) === group);
  const visible = rooms.filter(r => matches(r, filter) && r.roomNumber.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => b.requests.length - a.requests.length || a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true }));
  const locked = busy || stale;
  return <section className="panel cx-tablets"><div className="cx-pad">
    <p><a className="btn btn-sm" href="/tablet/demo" target="_blank" rel="noopener noreferrer">Open the demo room</a>{" "}
      Try the iPad screen without controlling a real room.</p>
    {can("tablets.manage") && <p>Enter a one-time code in the hotel app at <strong>/tablet</strong>. A new iPad replaces the one before it.</p>}
    {code && <div className="notice" role="status">Room {code.room}, <strong style={{ letterSpacing: 3 }}>{code.code}</strong>, Expires at {new Date(code.codeUntil).toLocaleTimeString()} <button className="btn" onClick={() => setCode(undefined)}>Hide code</button></div>}
    {tvCode && <div className="notice" role="status">Room {tvCode.room} TV, <strong style={{ letterSpacing: 3, fontSize: 28 }}>{tvCode.code}</strong>, Type this code on the TV within 10 minutes (expires at {new Date(tvCode.codeUntil).toLocaleTimeString()}) <button className="btn" onClick={() => setTvCode(undefined)}>Hide code</button></div>}
    {error && <p role="alert">{error}</p>}
    {stale && <p role="alert">Room status unavailable. {lastSync && "Last updated " + new Date(lastSync).toLocaleTimeString() + ". "}
      <button className="btn" onClick={() => refresh(n => n + 1)}>Retry</button></p>}
    <div role="group" aria-label="Filter room iPads" style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
      {groups.map(group => <button key={group} className="btn btn-sm" aria-label={group} aria-pressed={filter === group}
        onClick={() => setFilter(group)}>{group}, {rooms.filter(room => matches(room, group)).length}</button>)}
    </div>
    {filter === "Overdue" && <p>These iPads have not checked in for at least 100 seconds. Check power, connectivity and whether the app is open.</p>}
    <input className="input" type="search" aria-label="Find room" placeholder="Find room" value={query} onChange={e => setQuery(e.target.value)} />
    </div>
    <div className="table-wrap"><table className="dtable">
      <thead><tr><th>Room</th><th>iPad</th><th>TVs</th><th>Guest requests</th>{can("tablets.manage") && <th>Pairing</th>}</tr></thead>
      <tbody>{visible.map(({roomNumber, tablet, requests, tvs}) =>
        <tr key={roomNumber} style={{ cursor: "default" }}>
          <td><strong>{roomNumber}</strong>{tablet?.privacy && <p>Do not disturb</p>}</td>
          <td>{tablet?.lastSeen ? !stale && now - Date.parse(tablet.lastSeen) < 100000 ? "Online" : "Last seen " + new Date(tablet.lastSeen).toLocaleString() : "Unassigned"}</td>
          <td>{tvs.map(tv => <p key={tv.id}><strong>{tv.label}</strong>, {tv.pending ? "Waiting for code" : tv.lastSeen ? "Last seen " + new Date(tv.lastSeen).toLocaleString() : "Not seen yet"}{tv.speedAt && `. ${tv.speedMbps} Mbps on ${new Date(tv.speedAt).toLocaleDateString()}${tv.speedMbps! < 10 ? ", too slow for smooth TV" : ""}`}
            {can("tablets.manage") && <>{" "}<button className="btn btn-sm" disabled={locked} onClick={() => removeTv(tv.id, tv.label)}>Remove</button></>}</p>)}
            {can("tablets.manage") && <button className="btn btn-sm" disabled={locked} onClick={() => pairTv(roomNumber)}>Pair a TV</button>}</td>
          <td>{requests.map(r => <div key={r.id} style={{ marginBottom: 8 }}>{r.title}, {new Date(r.createdAt).toLocaleTimeString()}{r.note && <blockquote style={{ margin: "4px 0", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{r.note}</blockquote>} {r.note && <button className="btn btn-sm" onClick={() => setAnswer(roomNumber)}>Answer</button>} <button className="btn btn-sm" disabled={locked} onClick={() => send(roomNumber, "complete", r.id)}>Complete</button></div>)}</td>
          {can("tablets.manage") && <td><div className="cx-buttons"><button className="btn btn-sm" disabled={locked} onClick={() => send(roomNumber, "code")}>Get setup code</button>
            {(tablet?.lastSeen || tablet?.codeUntil) && <button className="btn btn-sm" disabled={locked} onClick={() => send(roomNumber, "revoke")}>Revoke</button>}</div></td>}
        </tr>)}</tbody>
    </table></div>
    {lastSync && rooms.length > 0 && !visible.length && <p className="cx-pad">No rooms match this filter.</p>}
    {!lastSync && !stale && <p className="cx-pad">Loading rooms…</p>}
    {lastSync && !rooms.length && <p className="cx-pad">Add an active room under Guests and rooms to begin.</p>}
    {answer && <MessageDialog heading={`Answer room ${answer}`} onClose={() => setAnswer(null)} onSend={async (title, body) => { await api(token, `/api/ops/rooms/${encodeURIComponent(answer)}/messages`, { method: "POST", body: JSON.stringify({ title, body }) }); }} />}
  </section>;
}
