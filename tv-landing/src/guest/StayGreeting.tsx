import { useEffect, useState } from "react";
import { roomFetch, type RoomState } from "./roomTv";
import { mediaUrl } from "../utils/mediaUrl";
import "./greeting.css";

type Greeting = { departure: boolean; hotel: string; message: string; video: string | null };

/** Runs once per visible stay or fresh checkout, independently of the TV reset receipt. */
export function StayGreeting({ state }: { state: RoomState | null }) {
  const [film, show] = useState<Greeting | null>(null);
  const [failed, fallback] = useState(false);
  const key = state?.occupied ? state.stay : state?.resetId;
  const departure = !state?.occupied;
  useEffect(() => {
    show(null); fallback(false);
    if (!key) return;
    const marker = "tv-greeting";
    try { if (sessionStorage.getItem(marker) === key) return; } catch { /* locked-down TV */ }
    let current = true;
    const hide = () => { current = false; show(null); };
    const timer = window.setTimeout(hide, 12_000);
    void roomFetch("/api/tv/greeting", { redirect: "error" }).then(async res => {
      if (res.status !== 200) return;
      const data = await res.json() as Greeting;
      if (!current || data.departure !== departure) return;
      try { sessionStorage.setItem(marker, key); } catch { /* optional */ }
      show(data);
    }).catch(() => undefined);
    return () => { current = false; window.clearTimeout(timer); };
  }, [key, departure]);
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
    <div><small>{film.hotel}</small><h1>{film.message}</h1>
      <button type="button" onClick={() => show(null)}>OK　·　Continue →</button>
    </div>
  </div>;
}
