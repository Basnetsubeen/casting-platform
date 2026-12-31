import { useEffect, useRef, useState } from "react";
import { roomFetch, type RoomState } from "./roomTv";
import { t } from "../i18n";
import { mediaUrl } from "../utils/mediaUrl";
import "./greeting.css";

type Greeting = { departure: boolean; goodbye?: string; useGoodbye?: boolean; hotel: string; message: string; video: string | null };

/** Runs once per visible stay or fresh checkout, independently of the TV reset receipt. */
export function StayGreeting({ state }: { state: RoomState | null }) {
  const [film, show] = useState<Greeting | null>(null);
  const [failed, fallback] = useState(false);
  const key = state?.occupied ? state.stay : state?.resetId;
  const departure = !state?.occupied;
  const room = state?.room;
  // Keep just the localized phrase in memory until this screen observes a reset.
  const goodbye = useRef<{ room: string; text: string } | null>(null);
  useEffect(() => {
    show(null); fallback(false);
    if (!key || !room) { goodbye.current = null; return; }
    if (!departure) goodbye.current = null;
    const marker = "tv-greeting";
    let seen = false;
    try { seen = sessionStorage.getItem(marker) === key; } catch { /* locked-down TV */ }
    if (seen && departure) return;
    let current = true;
    const hide = () => { current = false; show(null); };
    const timer = window.setTimeout(hide, 12_000);
    void roomFetch("/api/tv/greeting", { redirect: "error" }).then(async res => {
      if (!current) return;
      const previous = goodbye.current;
      if (departure) goodbye.current = null;
      if (res.status !== 200) return;
      const data = await res.json() as Greeting;
      if (!current || data.departure !== departure) return;
      if (!departure && data.goodbye) goodbye.current = { room, text: data.goodbye };
      if (seen) return;
      if (departure && data.useGoodbye && previous?.room === room) data.message = previous.text;
      try { sessionStorage.setItem(marker, key); } catch { /* optional */ }
      show(data);
    }).catch(() => undefined);
    return () => { current = false; window.clearTimeout(timer); };
  }, [key, departure, room]);
  useEffect(() => {
    if (!film) return;
    const skip = (event: KeyboardEvent) => {
      if (!["Enter", "Select", "OK", "Escape", "Back", "Backspace"].includes(event.key)) return;
      event.stopImmediatePropagation(); event.preventDefault(); show(null);
    };
    window.addEventListener("keydown", skip, true);
    const timer = window.setTimeout(() => show(null), 8000);
    return () => { window.removeEventListener("keydown", skip, true); window.clearTimeout(timer); };
  }, [film]);
  if (!film || !key || film.departure !== departure) return null;
  return <div className="stay-film" role="status">
    {film.video && !failed && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches &&
      <video muted autoPlay playsInline aria-hidden onError={() => fallback(true)}
        src={film.video.startsWith("/media/files/") ? mediaUrl(film.video) : film.video} />}
    <div><small>{film.hotel}</small><h1 dir="auto">{film.message}</h1>
      <button type="button" onClick={() => show(null)}>{t("Close")}</button>
    </div>
  </div>;
}
