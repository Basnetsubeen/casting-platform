import { useEffect, useRef, useState } from "react";
import type { IptvChannel, IptvGuide, IptvProgramme } from "../types/tvHome";
import { API_BASE } from "../utils/apiBase";
import { fetchWithTimeout } from "../utils/fetchWithTimeout";
import { isBack } from "../utils/mediaUrl";
import { useLiveData } from "../utils/useLiveData";
import { getTuner, type Tuner } from "../tuner";
import { getHlsTuner } from "../tuner/hls";
import { tileHref } from "../utils/theme";
import { CastBrandIcon } from "../components/NavIcons";
import { TileFrame, type TileViewProps } from "./TileListView";

const DIGIT_WINDOW_MS = 1500;
const BANNER_MS = 5000;
type Phase = "list" | "tuning" | "playing" | "unavailable";
type Reason = "tune_failed" | "no_signal";
type Source = "primary" | "backup";

async function getJson<T>(path: string): Promise<T> {
  const res = await fetchWithTimeout(`${API_BASE}${path}`, undefined, 10_000);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

function report(body: { event: "started" | "source_error" | "fallback" | "unavailable"; channelId: string; source: Source; reason?: Reason }) {
  // Diagnostics only: a lost report must never disturb the picture.
  void fetchWithTimeout(`${API_BASE}/api/iptv/playback`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, 5_000).catch(() => {});
}

function nowNext(programmes: IptvProgramme[] | undefined, now: number) {
  const list = programmes ?? [];
  return {
    now: list.filter((p) => Date.parse(p.startsAt) <= now && Date.parse(p.endsAt) > now).pop(),
    next: list.find((p) => Date.parse(p.startsAt) > now),
  };
}

/** CH+/CH- arrive as ChannelUp/Down, PageUp/Down, or the LG key codes 427/428. */
function keyName(e: KeyboardEvent): string {
  if (e.keyCode === 427) return "ChannelUp";
  if (e.keyCode === 428) return "ChannelDown";
  return e.key === "PageUp" ? "ChannelUp" : e.key === "PageDown" ? "ChannelDown" : e.key;
}

export function IptvView({ hls, tuner = hls ? getHlsTuner() : getTuner(), castTile, ...frame }: TileViewProps & { hls?: boolean; tuner?: Tuner & { lastMessage?: string | null }; castTile?: TileViewProps["tile"] }) {
  const cast = useRef<HTMLAnchorElement>(null);
  const scope = "?room=" + encodeURIComponent(frame.roomNumber);
  const lineup = useLiveData(() => hls
    // The appliance lineup has no sources: the channel id is what gets tuned.
    ? getJson<{ id: string; number: number; name: string; kind: "TV" | "RADIO" }[]>("/api/iptv/hls/channels"+scope).then((rows) => rows.map((r): IptvChannel => ({ ...r, source: r.id, backupSource: null, preferred: "primary" })))
    : getJson<IptvChannel[]>("/api/iptv/channels"+scope), 30_000, [scope, hls]);
  const guide = useLiveData(() => getJson<IptvGuide>("/api/iptv/guide"+scope), 30_000, [scope]);
  const channels = [...(lineup.data ?? [])].sort((a, b) => a.number - b.number);

  const [phase, setPhase] = useState<Phase>("list");
  const [current, setCurrent] = useState<IptvChannel | null>(null);
  const [rawFocus, setFocus] = useState(0);
  // The lineup refreshes under us and can shrink: never point past its end.
  const focus = Math.max(0, Math.min(rawFocus, channels.length - 1));
  const [banner, setBanner] = useState(false);
  const bannerTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [typed, setTyped] = useState("");
  const box = useRef<HTMLDivElement>(null);
  // One attempt: the sources to try in order, and which one is on the air.
  const attempt = useRef<{ channel: IptvChannel; order: Source[]; i: number } | null>(null);
  const phaseRef = useRef<Phase>("list");
  const digits = useRef({ text: "", timer: undefined as ReturnType<typeof setTimeout> | undefined });
  const setPhaseBoth = (p: Phase) => { phaseRef.current = p; setPhase(p); };

  /** Show the channel banner, hiding it BANNER_MS after the last call. */
  const flashBanner = () => {
    setBanner(true);
    clearTimeout(bannerTimer.current);
    bannerTimer.current = setTimeout(() => setBanner(false), BANNER_MS);
  };

  const tuneCurrent = () => {
    const a = attempt.current!;
    tuner.tune(a.order[a.i] === "backup" ? a.channel.backupSource! : a.channel.source);
  };

  const start = (channel: IptvChannel) => {
    const order: Source[] = !channel.backupSource ? ["primary"] : channel.preferred === "backup" ? ["backup", "primary"] : ["primary", "backup"];
    attempt.current = { channel, order, i: 0 };
    setCurrent(channel);
    flashBanner();
    setPhaseBoth("tuning");
    tuneCurrent();
  };

  const leavePlayback = () => {
    clearTimeout(bannerTimer.current);
    setBanner(false);
    tuner.stop();
    attempt.current = null;
    setCurrent(null);
    setPhaseBoth("list");
  };

  const step = (d: 1 | -1) => {
    if (!channels.length) return;
    const at = current ? channels.findIndex((c) => c.id === current.id) : focus;
    start(channels[(at + d + channels.length) % channels.length]);
  };

  /** Returns whether the key was used. */
  const onKey = (key: string): boolean => {
    if (/^(Digit)?\d$/.test(key)) {
      const d = digits.current;
      d.text = (d.text + key.slice(-1)).slice(-4);
      setTyped(d.text);
      flashBanner();
      clearTimeout(d.timer);
      d.timer = setTimeout(() => {
        const picked = keyRef.current.channels.find((c) => c.number === Number(d.text));
        d.text = "";
        setTyped("");
        if (picked) keyRef.current.start(picked);
      }, DIGIT_WINDOW_MS);
    } else if (key === "ChannelUp") step(1);
    else if (key === "ChannelDown") step(-1);
    else if (isBack(key) || key === "Back") {
      if (phase === "list") document.querySelector<HTMLAnchorElement>("a.tv-sub-back")?.click();
      else leavePlayback();
    } else if (phase === "list" && cast.current && document.activeElement === cast.current) {
      if (key === "Enter") cast.current.click();
      else if (["ArrowDown", "ArrowLeft", "ArrowRight"].includes(key))
        box.current?.querySelector<HTMLElement>(`[data-i="${focus}"]`)?.focus();
      else return false;
    } else if (phase === "list" && cast.current &&
        (key === "ArrowLeft" || key === "ArrowRight" || (key === "ArrowUp" && focus === 0))) {
      cast.current.focus();
    } else if (phase === "list" && channels.length) {
      if (key === "ArrowUp") setFocus(Math.max(focus - 1, 0));
      else if (key === "ArrowDown") setFocus(Math.min(focus + 1, channels.length - 1));
      else if (key === "Enter") start(channels[focus]);
      else return false;
    } else return false;
    return true;
  };

  // Listeners registered once read the latest closures through this ref.
  const keyRef = useRef({ onKey, channels, start });
  keyRef.current = { onKey, channels, start };

  useEffect(() => tuner.subscribe((e) => {
    if (e.type === "key") return void keyRef.current.onKey(e.key);
    const a = attempt.current;
    // A late answer for an abandoned tune is ignored; a stream that dies while playing (the HLS tuner gave up recovering) is not.
    if (!a || !(phaseRef.current === "tuning" || (phaseRef.current === "playing" && e.type === "failed"))) return;
    const source = a.order[a.i];
    // A tuner that names the source it answered for must not have a stale answer applied to the channel now on air.
    if (e.source && e.source !== (source === "backup" ? a.channel.backupSource : a.channel.source)) return;
    if (e.type === "playing") {
      report({ event: "started", channelId: a.channel.id, source });
      flashBanner();
      return setPhaseBoth("playing");
    }
    report({ event: "source_error", channelId: a.channel.id, source, reason: e.reason });
    if (a.i + 1 < a.order.length) {
      a.i++;
      report({ event: "fallback", channelId: a.channel.id, source: a.order[a.i], reason: e.reason });
      setPhaseBoth("tuning");
      tuneCurrent();
    } else {
      report({ event: "unavailable", channelId: a.channel.id, source, reason: e.reason });
      tuner.stop();
      clearTimeout(bannerTimer.current);
      setPhaseBoth("unavailable");
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [tuner]);

  // Leaving the screen releases the tuner.
  useEffect(() => () => { tuner.stop(); clearTimeout(digits.current.timer); clearTimeout(bannerTimer.current); }, [tuner]);

  // The tuner paints below the page while a channel is on.
  useEffect(() => {
    document.body.classList.toggle("iptv-live", phase === "tuning" || phase === "playing");
    return () => document.body.classList.remove("iptv-live");
  }, [phase]);

  useEffect(() => {
    if (phase === "list" && document.activeElement !== cast.current) box.current?.querySelector<HTMLElement>(`[data-i="${focus}"]`)?.focus();
  }, [focus, phase, channels.length]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (keyRef.current.onKey(keyName(e))) e.preventDefault(); };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const typedBanner = typed && <p className="iptv-live-banner" role="status">{typed}</p>;

  if (phase === "tuning" || phase === "playing") {
    return <>
      {(banner || phase === "tuning") && <p className="iptv-live-banner" role="status">{current?.number} {current?.name}{phase === "tuning" ? " · Tuning…" : ""}</p>}
      {typedBanner}
    </>;
  }

  const t = Date.now();
  return (
    <TileFrame {...frame}>
      {typedBanner}
      {phase === "unavailable" && <p role="alert" className="tv-sub-empty">{tuner.lastMessage || "This channel isn't available right now."}</p>}
      {phase === "list" && <>
        {castTile && <a className="live-cast" ref={cast} href={tileHref(castTile, frame.roomNumber, frame.tv)}>
          <CastBrandIcon size={27} /> Cast to this TV
        </a>}
        {lineup.failing && !lineup.data && <p role="status">Live TV isn't available right now.</p>}
        {!lineup.data && !lineup.failing && <p role="status">Loading channels…</p>}
        {lineup.data && !channels.length && <p className="tv-sub-empty">{hls ? "Live TV isn't available on this TV yet." : "No channels are available right now."}</p>}
        {!!channels.length && <div ref={box}>
          <ul className="tv-sub-list iptv-lineup" aria-label="Channel lineup">
            {channels.map((c, i) => {
              const { now, next } = nowNext(guide.data?.[c.id], t);
              return <li key={c.id}>
                <button type="button" className="tv-sub-item tv-pick" data-i={i} tabIndex={focus === i ? 0 : -1} onClick={() => { setFocus(i); start(c); }}>
                  <h2><span className="iptv-number">{c.number}</span>{c.name}{c.kind === "RADIO" ? " · Radio" : ""}</h2>
                  {now && <span className="tv-sub-meta iptv-now">Now · {now.title}</span>}
                  {next && <span className="tv-sub-meta iptv-now">Next · {next.title}</span>}
                </button>
              </li>;
            })}
          </ul>
        </div>}
      </>}
    </TileFrame>
  );
}
