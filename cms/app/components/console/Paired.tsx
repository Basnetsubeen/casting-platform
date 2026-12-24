"use client";

import Link from "next/link";
import { useState } from "react";
import { useCastSessions } from "../../hooks/useCastSessions";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { TrendPanel } from "../charts";
import { Panel, Table } from "../gateway/kit";

const at = (v: string) => new Date(v).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

export default function Paired({ token }: { token: string }) {
  const { can } = useCmsAuth();
  const { sessions, error } = useCastSessions(token);
  const [q, setQ] = useState(""), [busy, setBusy] = useState(""), [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const shown = sessions.filter((s) => !q.trim() || s.roomNumber.toLowerCase().includes(q.trim().toLowerCase()) || s.chromecastIp?.includes(q.trim()));
  // Ending one phone alone would let it pair again with the code on screen, so the room gets a new code too.
  async function reset(room: string) {
    if (!confirm(`Disconnect every phone in room ${room} and show a new pairing code on its TV?`)) return;
    setBusy(room);
    try { await api(token, "/api/rooms/" + encodeURIComponent(room) + "/end-session", { method: "POST" }); setMessage({ ok: true, text: `Room ${room} was reset. Its TV shows a new code.` }); }
    catch (e) { setMessage({ ok: false, text: (e as Error).message }); }
    finally { setBusy(""); }
  }
  return <>
    {message && <p className={"notice " + (message.ok ? "notice-ok" : "notice-error")} role={message.ok ? "status" : "alert"}>{message.text}</p>}
    <Panel title={error ? "Paired now" : `Paired now (${sessions.length})`} action={<input className="input" type="search" aria-label="Find a room" placeholder="Find a room" value={q} onChange={(e) => setQ(e.target.value)} />}>
      {error ? <p className="notice notice-error" role="alert">{error}.</p> : <Table head={["Room", "Chromecast", "Phone", "Paired", "Ends", ""]} empty={q ? "No room matches." : "No phones are paired now."}>
        {shown.map((s) => <tr key={s.guestSessionId} style={{ cursor: "default" }}><td><strong>{s.roomNumber}</strong></td><td className="mono">{s.chromecastIp || "—"}</td><td className="mono">…{s.guestDeviceId.slice(-6)}</td><td>{at(s.createdAt)}</td><td>{at(s.expiresAt)}</td>
          <td><div className="cx-buttons">{can("devices.view") && <Link className="btn btn-sm" href={"/casting/troubleshoot?room=" + encodeURIComponent(s.roomNumber)}>Check room</Link>}
            {can("guests.manage") && <button type="button" className="btn btn-sm btn-danger" disabled={!!busy} onClick={() => reset(s.roomNumber)}>{busy === s.roomNumber ? "Disconnecting…" : "Disconnect room"}</button>}</div></td></tr>)}</Table>}
    </Panel>
    <TrendPanel title="Paired over time" views={[{ id: "phones", label: "Phones paired", lines: [["Phones paired", "phones"]] }]} />
  </>;
}
