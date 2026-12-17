import { useEffect, useRef, useState } from "react";
import { API_BASE } from "../utils/apiBase";
import { fetchWithTimeout } from "../utils/fetchWithTimeout";
import { report } from "../utils/playbackReport";
import { createHlsTuner } from "../tuner/hls";
import type { IptvGuide } from "../types/tvHome";
import "./phone-live.css";

type Channel = { id: string; number: number; name: string; kind: string };

async function get(path: string): Promise<Response> {
  return fetchWithTimeout(`${API_BASE}${path}`, undefined, 10_000);
}

/** Hotel TV on a guest's phone (?view=live): pick a channel, it plays in the player at the top. */
export function PhoneLiveView() {
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [guide, setGuide] = useState<IptvGuide>({});
  const [current, setCurrent] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const mount = useRef<HTMLDivElement>(null);
  const tuner = useRef<ReturnType<typeof createHlsTuner>>();

  useEffect(() => {
    const t = (tuner.current = createHlsTuner({ mount: mount.current ?? undefined, controls: true }));
    const off = t.subscribe((e) => {
      setProblem(e.type === "failed" ? t.lastMessage || "This channel isn't available right now." : null);
      if (e.type === "playing" && e.source) report({ event: "started", channelId: e.source, source: "primary" });
      else if (e.type === "failed" && e.source) report({ event: "unavailable", channelId: e.source, source: "primary", reason: e.reason });
    });
    return () => { off(); t.stop(); };
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await get("/api/iptv/hls/channels");
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { message?: string } | null;
          if (alive) setBlocked(body?.message ?? "Hotel TV isn't available right now.");
          return;
        }
        if (alive) setChannels((await res.json()) as Channel[]);
        const g = await get("/api/iptv/hls/guide");
        if (alive && g.ok) setGuide((await g.json()) as IptvGuide);
      } catch {
        if (alive) setBlocked("Can't reach hotel TV. Make sure you're on the hotel Wi-Fi.");
      }
    })();
    return () => { alive = false; };
  }, []);

  const pick = (id: string) => { setCurrent(id); setProblem(null); tuner.current?.tune(id); };
  const t = Date.now();

  return (
    <main className="phone-live">
      <h1>Hotel TV</h1>
      <div className="phone-live-player" ref={mount} hidden={!current} />
      {problem && <p role="alert" className="phone-live-note">{problem}</p>}
      {blocked && <p role="alert" className="phone-live-note">{blocked}</p>}
      {channels && !channels.length && <p className="phone-live-note">No channels are available right now.</p>}
      <ul className="phone-live-list">
        {channels?.map((c) => {
          const list = guide[c.id] ?? [];
          const now = list.filter((p) => Date.parse(p.startsAt) <= t && Date.parse(p.endsAt) > t).pop();
          const next = list.find((p) => Date.parse(p.startsAt) > t);
          return (
            <li key={c.id}>
              <button type="button" className={c.id === current ? "on" : ""} aria-current={c.id === current} onClick={() => pick(c.id)}>
                <span className="phone-live-num">{c.number}</span>
                <span className="phone-live-text">
                  <strong>{c.name}</strong>
                  {now && <small>Now · {now.title}</small>}
                  {next && <small>Next · {next.title}</small>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
