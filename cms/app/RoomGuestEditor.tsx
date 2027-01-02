"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "./lib/api";
import { Panel, Table } from "./components/gateway/kit";
import MessageDialog from "./components/guest/MessageDialog";
import type { Words } from "./components/rooms/OtherLanguages";

type Msg = { id: string; title: string; body: string; sentAt: string; readAt: string | null };

type RoomRow = {
  id: string;
  roomNumber: string;
  chromecastIp: string;
  guestDisplayName?: string | null;
  guestSource?: "PMS" | "MANUAL" | null;
  isActive: boolean;
};

type Props = {
  backendUrl: string;
  token: string;
};

export default function RoomGuestEditor({ backendUrl, token }: Props) {
  const [rooms, setRooms] = useState<RoomRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [names, setNames] = useState<Record<string, string>>({});
  const [message, setMessageText] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);
  const [find, setFind] = useState(""), [show, setShow] = useState("all");
  const setMessage = (m: string | null, error = false) => { setMessageText(m); setIsError(error); };
  const [composing, setComposing] = useState<string | null>(null); // room number, or "" for all occupied rooms
  const [last, setLast] = useState<Record<string, Msg | null>>({});
  const loadLast = async (room: string) => {
    try {
      const list = await api<Msg[]>(token, `/api/ops/rooms/${encodeURIComponent(room)}/messages`);
      setLast((m) => ({ ...m, [room]: list[0] ?? null }));
    } catch (e) { setMessage("Could not load messages: " + (e as Error).message, true); }
  };
  const sendMessage = async (title: string, body: string, words: Words) => {
    if (composing === "") {
      const r = await api<{ sent: number }>(token, "/api/ops/messages/occupied", { method: "POST", body: { title, body, words } });
      setMessage(`Message sent to ${r.sent} occupied room${r.sent === 1 ? "" : "s"}.`);
    } else if (composing) {
      await api(token, `/api/ops/rooms/${encodeURIComponent(composing)}/messages`, { method: "POST", body: { title, body, words } });
      setMessage(`Message sent to room ${composing}.`);
      await loadLast(composing);
    }
  };

  const auth = useCallback(
    () => ({ Authorization: `Bearer ${token}` }),
    [token],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setMessage(null);
    try {
      const r = await fetch(`${backendUrl}/api/rooms`, { headers: auth() });
      if (!r.ok) throw new Error("Failed to load rooms");
      const data = (await r.json()) as RoomRow[];
      setRooms(data);
      const n: Record<string, string> = {};
      for (const rm of data) {
        n[rm.roomNumber] = rm.guestDisplayName ?? "";
      }
      setNames(n);
    } catch {
      setMessage("The rooms can’t be loaded right now.", true);
    } finally {
      setLoading(false);
    }
  }, [backendUrl, auth]);

  useEffect(() => {
    load();
  }, [load]);

  const saveCheckIn = async (roomNumber: string) => {
    const raw = names[roomNumber]?.trim();
    const guestDisplayName = raw === "" ? null : raw;
    setMessage(null);
    try {
      const r = await fetch(
        `${backendUrl}/api/rooms/${encodeURIComponent(roomNumber)}/guest`,
        {
          method: "PUT",
          headers: { ...auth(), "Content-Type": "application/json" },
          body: JSON.stringify({ guestDisplayName }),
        },
      );
      if (!r.ok) throw new Error("Save failed");
      setMessage(`Room ${roomNumber} saved.`);
      await load();
    } catch {
      setMessage("The name wasn’t saved. Try again.", true);
    }
  };

  const checkout = async (roomNumber: string) => {
    setNames((m) => ({ ...m, [roomNumber]: "" }));
    setMessage(null);
    try {
      const r = await fetch(
        `${backendUrl}/api/rooms/${encodeURIComponent(roomNumber)}/guest`,
        {
          method: "PUT",
          headers: { ...auth(), "Content-Type": "application/json" },
          body: JSON.stringify({ guestDisplayName: null }),
        },
      );
      if (!r.ok) throw new Error("Checkout failed");
      setMessage(`Room ${roomNumber} is checked out.`);
      await load();
    } catch {
      setMessage("The check-out didn’t work. Try again.", true);
    }
  };

  if (loading && !rooms.length) return <p className="muted">Loading rooms…</p>;
  const q = find.trim().toLowerCase();
  const shown = rooms.filter((r) => (show !== "occupied" || r.guestDisplayName) && (show !== "empty" || !r.guestDisplayName) && (!q || r.roomNumber.toLowerCase().includes(q) || r.guestDisplayName?.toLowerCase().includes(q)));
  const occupied = rooms.filter((r) => r.guestDisplayName).length;

  return <>
    {composing !== null && <MessageDialog heading={composing === "" ? "Message all occupied rooms" : `Message room ${composing}`} onSend={sendMessage} onClose={() => setComposing(null)} />}
    {message && <p className={"notice " + (isError ? "notice-error" : "notice-ok")} role={isError ? "alert" : "status"}>{message}</p>}
    <Panel title={`${occupied} of ${rooms.length} rooms occupied`} note="The guest name appears in the TV’s welcome line. Checking out also disconnects the guest’s phones."
      action={<button type="button" className="btn btn-sm" disabled={!occupied} onClick={() => setComposing("")}>Message all occupied rooms</button>}>
      <div className="cx-room"><input className="input" type="search" aria-label="Find a room or guest" placeholder="Find a room or guest" value={find} onChange={(e) => setFind(e.target.value)} />
        <select className="select" aria-label="Show" value={show} onChange={(e) => setShow(e.target.value)}><option value="all">All rooms</option><option value="occupied">Occupied</option><option value="empty">Empty</option></select></div>
      <Table head={["Room", "Guest name on the TV", "Set by", "Chromecast", "Last message", ""]} empty={rooms.length ? "No room matches." : "No rooms yet. They come from the property system, or from Device setup."}>
        {shown.map((rm) => { const name = names[rm.roomNumber] ?? "", changed = name.trim() !== (rm.guestDisplayName ?? ""), sent = last[rm.roomNumber]; return <tr key={rm.id} className={rm.isActive ? undefined : "cx-off"} style={{ cursor: "default" }}>
          <td><strong>{rm.roomNumber}</strong>{!rm.isActive && <small className="cx-hint">Not in use</small>}</td>
          <td><form className="cx-row" onSubmit={(e) => { e.preventDefault(); void saveCheckIn(rm.roomNumber); }}><input className="input" aria-label={"Guest name for room " + rm.roomNumber} placeholder="Empty" value={name} onChange={(e) => setNames((m) => ({ ...m, [rm.roomNumber]: e.target.value }))} />
            {changed && <button className="btn btn-sm btn-primary">{rm.guestDisplayName ? "Save" : "Check in"}</button>}</form></td>
          <td>{rm.guestSource ? rm.guestSource === "PMS" ? "Property system" : "Staff" : "—"}</td><td className="mono">{rm.chromecastIp || "—"}</td>
          <td style={{ whiteSpace: "normal" }}>{rm.roomNumber in last ? sent ? <>{sent.title}, {sent.readAt ? "Read" : "Not read yet"}</> : "None sent" : <button type="button" className="btn btn-sm" aria-label={"Show the last message to room " + rm.roomNumber} onClick={() => loadLast(rm.roomNumber)}>Show</button>}</td>
          <td><div className="cx-buttons">{rm.guestDisplayName && <><button type="button" className="btn btn-sm" aria-label={"Message room " + rm.roomNumber} onClick={() => setComposing(rm.roomNumber)}>Message</button>
            <button type="button" className="btn btn-sm" aria-label={"Check out room " + rm.roomNumber} onClick={() => { if (confirm(`Check out room ${rm.roomNumber}? The guest’s name is cleared and their phones are disconnected.`)) void checkout(rm.roomNumber); }}>Check out</button></>}</div></td></tr>; })}
      </Table>
    </Panel>
  </>;
}
