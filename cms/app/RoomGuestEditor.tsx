"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "./lib/api";
import MessageDialog from "./components/guest/MessageDialog";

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
  const setMessage = (m: string | null, error = false) => { setMessageText(m); setIsError(error); };
  const [composing, setComposing] = useState<string | null>(null); // room number, or "" for all occupied rooms
  const [last, setLast] = useState<Record<string, Msg | null>>({});
  const loadLast = async (room: string) => {
    try {
      const list = await api<Msg[]>(token, `/api/ops/rooms/${encodeURIComponent(room)}/messages`);
      setLast((m) => ({ ...m, [room]: list[0] ?? null }));
    } catch (e) { setMessage("Could not load messages: " + (e as Error).message, true); }
  };
  const sendMessage = async (title: string, body: string) => {
    if (composing === "") {
      const r = await api<{ sent: number }>(token, "/api/ops/messages/occupied", { method: "POST", body: { title, body } });
      setMessage(`Message sent to ${r.sent} occupied room${r.sent === 1 ? "" : "s"}.`);
    } else if (composing) {
      await api(token, `/api/ops/rooms/${encodeURIComponent(composing)}/messages`, { method: "POST", body: { title, body } });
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
      setMessage("Could not load rooms (admin API).", true);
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
      setMessage(`Updated room ${roomNumber}.`);
      await load();
    } catch {
      setMessage("Save failed. Check token and room number.", true);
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
      setMessage(`Checked out room ${roomNumber} — guest name cleared on TV / APIs.`);
      await load();
    } catch {
      setMessage("Checkout failed.", true);
    }
  };

  if (loading) {
    return <p style={{ color: "var(--muted)" }}>Loading rooms…</p>;
  }

  return (
    <div style={{ display: "grid", gap: "20px" }}>
      <p style={{ margin: 0, color: "var(--muted)", maxWidth: 720, lineHeight: 1.6 }}>
        Set the name shown on the in-room TV welcome line (e.g.{" "}
        <strong>MR RAM</strong>). It builds <strong>Welcome to [hotel name] …</strong> using the
        hotel name from <strong>Landing Page</strong>. Use <strong>Check out</strong> to clear the
        guest for that room (same as ending a stay).
      </p>

      <div><button type="button" className="btn" onClick={() => setComposing("")}>Message all occupied rooms</button></div>
      {composing !== null && <MessageDialog heading={composing === "" ? "Message all occupied rooms" : `Message room ${composing}`}
        onSend={sendMessage} onClose={() => setComposing(null)} />}

      {message ? (
        <div
          style={{
            padding: "12px 16px",
            borderRadius: 8,
            background: isError ? "var(--danger-soft)" : "var(--success-soft)",
            color: isError ? "var(--danger)" : "var(--success)",
          }}
        >
          {message}
        </div>
      ) : null}

      {rooms.length === 0 ? (
        <p style={{ color: "var(--muted)" }}>
          No rooms in the system. Create rooms via{" "}
          <code>POST /api/rooms</code> or run the database seed (includes demo room 101).
        </p>
      ) : (
        <div style={{ display: "grid", gap: "16px" }}>
          {rooms.map((rm) => (
            <div
              key={rm.id}
              style={{
                background: "white",
                padding: "20px",
                borderRadius: "12px",
                boxShadow: "0 2px 8px rgba(0,0,0,0.06)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: "12px",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <div>
                  <strong style={{ fontSize: "18px" }}>Room {rm.roomNumber}</strong>
                  <span
                    style={{
                      marginLeft: 12,
                      fontSize: "13px",
                      color: rm.isActive ? "var(--success)" : "var(--danger)",
                    }}
                  >
                    {rm.isActive ? "Active" : "Inactive"}
                  </span>
                  <p style={{ margin: "6px 0 0", fontSize: "12px", color: "var(--muted)" }}>
                    Chromecast IP: {rm.chromecastIp}
                    {rm.guestSource && ` · ${rm.guestSource === "PMS" ? "From PMS" : "Entered by staff"}`}
                  </p>
                </div>
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "10px",
                    alignItems: "center",
                  }}
                >
                  <input
                    type="text"
                    placeholder='Guest display e.g. "MR RAM"'
                    value={names[rm.roomNumber] ?? ""}
                    onChange={(e) =>
                      setNames((m) => ({
                        ...m,
                        [rm.roomNumber]: e.target.value,
                      }))
                    }
                    style={{
                      padding: "10px 14px",
                      border: "1px solid var(--line)",
                      borderRadius: 8,
                      minWidth: 220,
                      fontFamily: "Inter, Arial",
                    }}
                  />
                  {rm.guestDisplayName && <button type="button" className="btn" onClick={() => setComposing(rm.roomNumber)}>Message room</button>}
                  <button
                    type="button"
                    onClick={() => saveCheckIn(rm.roomNumber)}
                    style={{
                      padding: "10px 18px",
                      background: "var(--accent)",
                      color: "white",
                      border: "none",
                      borderRadius: 8,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    Save check-in
                  </button>
                  <button
                    type="button"
                    onClick={() => checkout(rm.roomNumber)}
                    style={{
                      padding: "10px 18px",
                      background: "var(--canvas)",
                      color: "var(--ink-soft)",
                      border: "1px solid var(--line)",
                      borderRadius: 8,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    Check out (clear)
                  </button>
                </div>
              </div>
              <p style={{ margin: "10px 0 0", fontSize: "13px" }}>
                {rm.roomNumber in last
                  ? last[rm.roomNumber]
                    ? <>Last message: <strong>{last[rm.roomNumber]!.title}</strong> · {last[rm.roomNumber]!.readAt ? "Read" : "Not read yet"}</>
                    : "No messages sent."
                  : <button type="button" className="btn" onClick={() => loadLast(rm.roomNumber)}>Show last message</button>}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
