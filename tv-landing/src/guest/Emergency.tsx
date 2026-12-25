import { useEffect, useRef, useState, type ReactNode } from "react";
import { API_BASE } from "../utils/apiBase";
import { fetchWithTimeout } from "../utils/fetchWithTimeout";
import { getToken } from "./roomTv";
import { useChime } from "./RoomOverlay";
import "./emergency.css";

export type EmergencyMessage = { id: string; kind: "emergency" | "drill" | "clear"; texts: { language: string; title: string; body: string }[] };
const POLL_MS = 5000;

/** While the hotel has an emergency message up, it replaces the whole page, so video, casting pages and sound stop too. */
export function EmergencyGate({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<EmergencyMessage | null>(null), [read, setRead] = useState(""), [closed, setClosed] = useState("");
  const latest = useRef({ message, read });
  latest.current = { message, read };
  const ask = useRef<() => void>(() => {});
  useEffect(() => {
    let on = true, seq = 0;
    const load = async () => {
      const mine = ++seq, { message: up, read: done } = latest.current, q = new URLSearchParams();
      const room = new URLSearchParams(window.location.search).get("room"), token = getToken();
      if (room) q.set("room", room);
      if (up && !document.hidden) { q.set("shown", up.id); if (done === up.id) q.set("read", "1"); }
      try {
        const res = await fetchWithTimeout(`${API_BASE}/api/emergency?${q}`, { cache: "no-store", headers: token ? { "X-Room-Tv": token } : {} }, 8000);
        if (!res.ok) return;
        const { active } = (await res.json()) as { active: EmergencyMessage | null };
        if (on && mine === seq) setMessage((was) => (was?.id === active?.id ? was : active));
      } catch { /* What is on the screen stays there until the hotel system says it is over. */ }
    };
    ask.current = () => void load();
    void load();
    const timer = window.setInterval(load, POLL_MS);
    return () => { on = false; window.clearInterval(timer); };
  }, []);
  const up = message && message.id !== closed ? message : null;
  // Tell the hotel at once that it is showing, and that somebody read it.
  useEffect(() => { if (up) ask.current(); }, [up?.id, read]);
  useChime(!!up && up.kind !== "clear" && read !== up.id);
  useEffect(() => {
    if (!up) return;
    const key = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopImmediatePropagation();
      if (["Enter", "OK", "Select"].includes(e.key) && !e.repeat) { if (up.kind === "clear") setClosed(up.id); else setRead(up.id); }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [up]);
  return up ? <EmergencyScreen message={up} read={read === up.id} /> : <>{children}</>;
}

export function EmergencyScreen({ message, read }: { message: EmergencyMessage; read: boolean }) {
  return <main className="emergency" data-kind={message.kind} data-count={message.texts.length > 2 ? "many" : message.texts.length} role="alert">
    {message.kind === "drill" && <p className="emergency__drill">This is a drill</p>}
    <div className="emergency__texts">{message.texts.map((t) => <section key={t.language}><h1>{t.title}</h1><p>{t.body}</p></section>)}</div>
    <footer>{message.kind === "clear" ? "Press OK to continue." : read ? "Thank you. The hotel knows you have read this." : "Press OK to tell the hotel you have read this."}</footer>
  </main>;
}
