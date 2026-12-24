import { useEffect, useRef, useState } from "react";
import { SetupTvView } from "../guest/SetupTvView";
import { API_BASE } from "../utils/apiBase";
import { fetchWithTimeout } from "../utils/fetchWithTimeout";
import { imageSrc } from "../utils/mediaUrl";
import "./lobby-screen.css";

/** Mirrors GET /api/screen in backend/src/screens.ts. */
type Item = { id: string; url: string; type: "IMAGE" | "VIDEO" | "EVENTS"; seconds: number };
type Event = { title: string; place: string; startsAt: string; endsAt: string };
export type Playing = { name: string; now: string; timeZone: string; alert: string | null; ticker: string | null; clock: boolean; items: Item[]; events?: Event[] };
/** How many events fit on one page. */
const PAGE = 6;
const KEY = "lobbyScreenToken";

async function connect(code: string) {
  const res = await fetchWithTimeout(API_BASE + "/api/screen/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) }, 10_000);
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.token) throw new Error(body?.message ?? "Could not connect this screen. Try again.");
  localStorage.setItem(KEY, body.token);
  return body.token as string;
}

/** A screen outside the rooms (?view=screen). It keeps playing what it has through network trouble. */
export function LobbyScreen() {
  const [token, setToken] = useState(() => localStorage.getItem(KEY));
  const [data, setData] = useState<Playing | null>(null);
  useEffect(() => {
    if (!token) return;
    let on = true;
    const load = async () => {
      try {
        const res = await fetchWithTimeout(API_BASE + "/api/screen", { cache: "no-store", headers: { "X-Screen": token } }, 10_000);
        if (!on) return;
        // Staff removed this screen or connected another in its place.
        if (res.status === 401) { localStorage.removeItem(KEY); setToken(null); setData(null); return; }
        if (res.ok) setData(await res.json());
      } catch { /* keep playing */ }
    };
    void load();
    const timer = setInterval(load, 20_000);
    return () => { on = false; clearInterval(timer); };
  }, [token]);
  if (!token) return <SetupTvView title="Connect this screen" connect={connect} onDone={setToken} onCancel={() => {}} />;
  if (!data) return <div className="lobby" role="status"><p className="lobby-wait">Connecting to the hotel system</p></div>;
  return <Show data={data} />;
}

export function Show({ data }: { data: Playing }) {
  const [at, setAt] = useState(0), [time, setTime] = useState(() => new Date());
  const events = data.events ?? [];
  // Today's events take a turn after the pictures, or stay up when there is nothing else.
  const items: Item[] = events.length || (data.events && !data.items.length) ? [...data.items, ...Array.from({ length: Math.max(1, Math.ceil(events.length / PAGE)) }, (_, n): Item => ({ id: "events" + n, url: "", type: "EVENTS", seconds: 15 }))] : data.items;
  const list = items.map((i) => i.id + i.seconds).join();
  const item = items[at % Math.max(1, items.length)] as Item | undefined, upcoming = items[(at + 1) % Math.max(1, items.length)] as Item | undefined;
  const failed = useRef(0);
  const next = () => setAt((n) => n + 1);
  useEffect(() => { setAt(0); failed.current = 0; }, [list]);
  useEffect(() => {
    // One picture stays up. A video moves on by itself, with a limit in case it stalls.
    if (!item || (items.length === 1 && item.type !== "VIDEO")) return;
    const timer = setTimeout(next, item.type !== "VIDEO" ? item.seconds * 1000 : 15 * 60_000);
    return () => clearTimeout(timer);
  }, [at, list]);
  useEffect(() => { const t = setInterval(() => setTime(new Date()), 5000); return () => clearInterval(t); }, []);
  // A broken file is skipped, but a list of only broken files must not spin.
  const skip = () => { failed.current++; setTimeout(next, failed.current >= items.length ? 30_000 : 500); };
  const hour = (at: string) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone: data.timeZone });
  if (data.alert) return <div className="lobby lobby-alert" role="alert"><p>{data.alert}</p></div>;
  return (
    <div className="lobby">
      {item?.type === "IMAGE" && <img key={at} className="lobby-item" src={imageSrc(item.url)} alt="" onLoad={() => { failed.current = 0; }} onError={skip} />}
      {item?.type === "VIDEO" && <video key={at} className="lobby-item" src={imageSrc(item.url)} autoPlay muted playsInline loop={items.length === 1} onPlaying={() => { failed.current = 0; }} onEnded={next} onError={skip} />}
      {item?.type === "EVENTS" && <section className="lobby-events"><h1>Today</h1>{events.length ? <ul>{events.slice(Number(item.id.slice(6)) * PAGE).slice(0, PAGE).map((e) => <li key={e.title + e.startsAt}><time>{Date.parse(e.startsAt) <= +time ? "Now" : hour(e.startsAt)}</time><div><strong>{e.title}</strong><span>{e.place}</span></div><time>until {Date.parse(e.endsAt) - +time > 86_400_000 ? new Date(e.endsAt).toLocaleDateString([], { weekday: "short", timeZone: data.timeZone }) : hour(e.endsAt)}</time></li>)}</ul> : <p>No events today</p>}</section>}
      {upcoming?.type === "IMAGE" && upcoming !== item && <link rel="preload" as="image" href={imageSrc(upcoming.url)} />}
      {(data.clock || data.ticker) && (
        <div className="lobby-foot">
          {data.ticker && <div className="lobby-ticker"><span style={{ animationDuration: Math.max(18, data.ticker.length / 5) + "s" }}>{data.ticker}</span></div>}
          {data.clock && <time>{time.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone: data.timeZone })}</time>}
        </div>
      )}
    </div>
  );
}
