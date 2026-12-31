import { useEffect, useRef, useState } from "react";
import { API_BASE } from "../utils/apiBase";
import { fetchWithTimeout } from "../utils/fetchWithTimeout";
import { useLiveData } from "../utils/useLiveData";
import { report, WATCHING_MS } from "../utils/playbackReport";
import { createHlsTuner } from "../tuner/hls";
import { useChoice } from "../utils/sound";
import { behindText, useShift } from "../utils/useShift";
import type { IptvGuide, IptvProgramme } from "../types/tvHome";
import "@fontsource/dm-sans/latin-400.css";
import "@fontsource/newsreader/latin-500.css";
import { earlierOn, whenShown } from "../utils/earlier";
import { EarlierPlayer } from "./EarlierPlayer";
import "./schedule.css";
import "./phone-live.css";

type Channel = { id: string; number: number; name: string; kind: string };

async function get(path: string): Promise<Response> {
  return fetchWithTimeout(`${API_BASE}${path}`, undefined, 10_000);
}

/** Hotel TV on a guest's phone (?view=live): pick a channel, it plays in the player at the top. */
export function PhoneLiveView() {
  const lineup = useLiveData(async () => {
    const res = await get("/api/iptv/hls/channels");
    if (res.status === 401 || res.status === 403) {
      const body = await res.json().catch(() => null);
      return { channels: [] as Channel[], blocked: String(body?.message || "Sign in to hotel Wi-Fi to watch TV.") };
    }
    if (!res.ok) throw Error();
    const rows = await res.json();
    if (!Array.isArray(rows)) throw Error();
    return { channels: rows as Channel[], blocked: null };
  }, 30_000, []);
  const channels = lineup.data?.channels;
  const blocked = lineup.data?.blocked;
  const allowed = !!channels?.length && !blocked;
  const listings = useLiveData(allowed ? async () => {
    const res = await get("/api/iptv/hls/guide");
    if (!res.ok) throw Error();
    return await res.json() as IptvGuide;
  } : null, 30_000, [allowed]);
  const guide = listings.data ?? {};
  const [t, tick] = useState(Date.now);
  const [current, setCurrent] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [onAir, setOnAir] = useState<string | null>(null);
  const [query, search] = useState("");
  const [kind, filter] = useState("All");
  const mount = useRef<HTMLDivElement>(null);
  const tuner = useRef<ReturnType<typeof createHlsTuner>>();
  const [shift, readShift] = useShift(tuner.current, !!onAir && onAir === current);
  const [sound, chooseSound] = useChoice(tuner.current?.sound, !!onAir && onAir === current);
  const [subtitles, chooseSubtitles] = useChoice(tuner.current?.subtitles, !!onAir && onAir === current);
  const [earlier, setEarlier] = useState<IptvProgramme[]>([]), [watching, setWatching] = useState<{ channel: Channel; item: IptvProgramme } | null>(null);
  useEffect(() => {
    setEarlier([]);
    if (!current) return;
    let on = true;
    void earlierOn(current).then((rows) => on && setEarlier(rows));
    return () => { on = false; };
  }, [current]);
  const move = (what: "toggle" | "live" | -30 | 30) => {
    const s = tuner.current?.shift;
    if (typeof what === "number") s?.skip(what); else s?.[what]();
    readShift();
  };

  useEffect(() => {
    const t = (tuner.current = createHlsTuner({ mount: mount.current ?? undefined, controls: true }));
    const off = t.subscribe((e) => {
      if (e.type === "recovered") {
        report({ event: "recovered", channelId: e.source, source: "primary", evidence: e.evidence, elapsedMs: e.elapsedMs });
        return;
      }
      setOnAir(e.type === "playing" && e.source ? e.source : null);
      setProblem(e.type === "failed" ? t.lastMessage || "This channel isn't available right now." : null);
      if (e.type === "playing" && e.source) report({ event: "started", retried:e.retried, traceId: e.traceId, channelId: e.source, source: "primary" });
      else if (e.type === "failed" && e.source) report({ event: "unavailable", traceId: e.traceId, channelId: e.source, source: "primary", reason: e.reason });
    });
    return () => { off(); t.stop(); };
  }, []);

  useEffect(() => {
    if (!onAir || onAir !== current) return;
    const timer = window.setInterval(() => { if (!mount.current?.querySelector("video")?.paused) report({ event: "watching", channelId: onAir, source: "primary" }); }, WATCHING_MS);
    return () => window.clearInterval(timer);
  }, [onAir, current]);

  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!current || !channels || channels.some(c => c.id === current)) return;
    tuner.current?.stop();
    setCurrent(null);
    setProblem(blocked ? null : "The lineup changed. Choose another channel.");
  }, [channels, current, blocked]);

  const pick = (id: string) => {
    setCurrent(id);
    setProblem(null);
    tuner.current?.tune(id);
    document.scrollingElement?.scrollTo?.(0, 0);
  };
  const stop = () => { tuner.current?.stop(); setCurrent(null); setProblem(null); };
  const options = ["All", "TV", "RADIO"].filter(k => k === "All" || channels?.some(c => c.kind === k));
  const selected = options.includes(kind) ? kind : "All";
  const term = query.trim().toLowerCase();
  const rows = (channels ?? []).filter(c => selected === "All" || c.kind === selected).map(c => {
    const list = guide[c.id] ?? [];
    const now = list.filter(p => Date.parse(p.startsAt) <= t && Date.parse(p.endsAt) > t).pop();
    const next = list.find(p => Date.parse(p.startsAt) > t);
    return { c, now, next };
  }).filter(({ c, now, next }) => [c.number, c.name, now?.title, next?.title].join(" ").toLowerCase().includes(term));


  return (
    <main className="phone-live">
      <header>
        <div className="phone-band"><svg aria-hidden width="26" height="20" viewBox="0 0 26 20" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M2 9v2M7 5v10M12 1v18M17 6v8M22 8v4"/>
        </svg> IN-ROOM GUIDE
          <time>{new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
        </div>
        <h1>Hotel TV</h1>
      </header>
      <div className="phone-live-player" ref={mount} hidden={!current} />
      {current && <div className="phone-controls">
        <strong>{channels?.find(c => c.id === current)?.name}</strong>
        {problem && <button onClick={() => pick(current)}>Retry</button>}
        <button onClick={stop}>Stop</button>
      </div>}
      {shift && <div className="phone-controls phone-shift" role="group" aria-label="Pause and go back">
        <span role="status">{behindText(shift)}</span>
        <button onClick={() => move(-30)} disabled={shift.back < 5}>Back 30 s</button>
        <button onClick={() => move("toggle")}>{shift.paused ? "Play" : "Pause"}</button>
        <button onClick={() => move("live")} disabled={!shift.behind && !shift.paused}>Go live</button>
      </div>}
      {(sound || subtitles) && <div className="phone-controls phone-words">
        {sound && <label>Sound <select value={sound.now} onChange={(e) => chooseSound(e.target.value)}>
          {sound.list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select></label>}
        {subtitles && <label>Subtitles <select value={subtitles.now} onChange={(e) => chooseSubtitles(e.target.value)}>
          {subtitles.list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select></label>}
        {subtitles && document.fullscreenEnabled && <button onClick={() => void mount.current?.requestFullscreen().catch(() => {})}>Full screen</button>}
      </div>}
      {problem && <p role="alert" className="phone-live-note">{problem}</p>}
      {!!earlier.length && <details className="phone-earlier"><summary>Watch from the start</summary><ul>
        {earlier.map((p) => <li key={p.startsAt}><button type="button" onClick={() => { const channel = channels?.find((c) => c.id === current); if (channel) { stop(); setWatching({ channel, item: p }); } }}>
          <time>{whenShown(p.startsAt, t)}</time><span>{p.title}</span></button></li>)}
      </ul></details>}
      {watching && <EarlierPlayer touch channel={watching.channel} programme={watching.item} onClose={() => setWatching(null)} />}
      {blocked && <p role="alert" className="phone-live-note">{blocked}</p>}
      {!blocked && (lineup.failing || listings.failing) && <p role="status" className="phone-live-note">
        {lineup.failing ? "Reconnecting to hotel TV…" : "Refreshing programme times…"}
      </p>}
      {!channels && !lineup.failing && <p role="status">Loading channels…</p>}
      {!blocked && channels && !channels.length && <p className="phone-live-note">No channels are available right now. The guide will refresh automatically.</p>}
      {allowed && <>
        <input type="search" value={query} onChange={e => search(e.target.value)}
          placeholder="Find a channel or programme" aria-label="Find a channel or programme" />
        <nav aria-label="Channel type">
          {options.map(k => <button key={k} aria-pressed={selected === k} onClick={() => filter(k)}>
            {k === "RADIO" ? "Radio" : k}
          </button>)}
          <small>{rows.length} {rows.length === 1 ? "station" : "stations"}</small>
        </nav>
        {!rows.length && <p className="phone-live-note">No matches. <button onClick={() => { search(""); filter("All"); }}>Clear filters</button></p>}
      </>}
      <ul className="phone-live-list">
        {rows.map(({ c, now, next }) => {
          return (
            <li key={c.id}>
              <button type="button" className={c.id === current ? "on" : ""} aria-current={c.id === current} onClick={() => pick(c.id)}>
                <span className="phone-live-num"><small>{c.kind === "RADIO" ? "Radio" : "TV"}</small>{String(c.number).padStart(2, "0")}</span>
                <span className="phone-live-text">
                  <strong>{c.name}</strong>
                  {now && <small>Now · {now.title}</small>}
                  {now && <progress aria-label="Programme elapsed" value={t - Date.parse(now.startsAt)}
                    max={Date.parse(now.endsAt) - Date.parse(now.startsAt)} />}
                  {next && <small>Next · {next.title}</small>}
                </span>
                <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="currentColor">
                  <path d="M8 5v14l11-7z" />
                </svg>
              </button>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
