import { t } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { SubtitleLayer } from "../tuner/subtitles";
import type { Sound } from "../tuner/types";
import type { IptvProgramme } from "../types/tvHome";
import { openEarlier } from "../utils/earlier";
import { isBack } from "../utils/mediaUrl";
import { subtitleName } from "../utils/sound";

const BANNER_MS = 5000;
const time = (s: number) => {
  const v = Math.max(0, Math.floor(s)), pad = (n: number) => String(n).padStart(2, "0");
  return (v >= 3600 ? Math.floor(v / 3600) + ":" + pad(Math.floor(v / 60) % 60) : Math.floor(v / 60)) + ":" + pad(v % 60);
};
const SKIP: Record<string, number> = { ArrowLeft: -30, MediaRewind: -30, ArrowRight: 30, MediaFastForward: 30, ArrowDown: -300, ArrowUp: 300 };

/** One earlier programme, full screen. `touch` is a guest's phone, with the phone's own controls. */
export const EarlierPlayer = ({ channel, programme, onClose, touch }: { channel: { id: string; name: string }; programme: IptvProgramme; onClose: () => void; touch?: boolean }) =>
  <VideoPlayer id={channel.id + programme.startsAt} title={programme.title} from={channel.name} kind="programme" open={() => openEarlier(channel.id, programme.startsAt)} onClose={onClose} touch={touch} />;

type Player = { id: string; title: string; /** Shown after the time. */ from?: string; kind: "programme" | "film"; open: () => Promise<{ url: string; at?: number; subtitles?: Sound[] }>; onClose: () => void; onPlace?: (seconds: number) => void; touch?: boolean };
/** Full-screen video with remote control keys. `open` gives a playlist or a file, and is asked again when the address stops working. */
export function VideoPlayer({ id, title, from, kind, open, onClose, onPlace, touch }: Player) {
  const video = useRef<HTMLVideoElement>(null), close = useRef(onClose), ask = useRef(open), place = useRef(onPlace);
  close.current = onClose; ask.current = open; place.current = onPlace;
  const [state, setState] = useState<"opening" | "playing" | "paused" | "ended">("opening"), [problem, setProblem] = useState("");
  const [at, setAt] = useState({ now: 0, end: 0 }), [banner, setBanner] = useState(true), [attempt, setAttempt] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(), left = useRef(0), words = useRef<SubtitleLayer>();
  const [subtitles, setSubtitles] = useState<ReturnType<SubtitleLayer["read"]>>(null);
  const choose = (id: string) => { words.current?.choose(id); setSubtitles(words.current?.read() ?? null); };
  const show = () => { setBanner(true); clearTimeout(timer.current); timer.current = setTimeout(() => setBanner(false), BANNER_MS); };

  useEffect(() => {
    const v = video.current!;
    const text = (words.current = new SubtitleLayer(v));
    let on = true, second = false, hls: { destroy(): void } | null = null;
    const failed = (error?: Error) => {
      if (!on) return;
      hls?.destroy(); hls = null;
      // Once by itself, with a new ticket and from the same place.
      if (!second && !error) { second = true; void load(); return; }
      setProblem(error?.message || (kind === "film" ? "This film can’t be played right now." : "This programme can’t be played right now."));
    };
    const load = async () => {
      try {
        const { url, at, subtitles } = await ask.current();
        if (!on) return;
        if (!left.current && at) left.current = at;
        const resume = () => { if (left.current > 1) v.currentTime = left.current; void v.play?.()?.catch(() => {}); };
        if (kind === "film") { v.src = url; v.addEventListener("loadedmetadata", resume, { once: true }); return; }
        const native = v.canPlayType("application/vnd.apple.mpegurl");
        const Hls = native !== "probably" && typeof MediaSource !== "undefined" ? await import("hls.js").then((m) => m.default).catch(() => null) : null;
        if (!on) return;
        if (Hls?.isSupported()) {
          const h = new Hls({ startPosition: left.current });
          hls = h;
          h.on(Hls.Events.ERROR, (_e, data) => { if (data.fatal && hls === h) failed(); });
          h.on(Hls.Events.FRAG_BUFFERED, (_e, { frag }) => { if (hls === h && frag.type === "main") text.piece(frag.url, frag.start); });
          text.offer(subtitles ?? []);
          setSubtitles(text.read());
          h.loadSource(url);
          h.attachMedia(v);
          void v.play?.()?.catch(() => {});
        } else if (native) {
          v.src = url;
          v.addEventListener("loadedmetadata", resume, { once: true });
        } else failed(new Error("This TV can’t play earlier programmes."));
      } catch (error) { failed(error as Error); }
    };
    const onError = () => failed();
    const onTime = () => { left.current = v.currentTime; const s = v.seekable; setAt({ now: v.currentTime, end: s?.length ? s.end(s.length - 1) : 0 }); if (v.currentTime > 60) second = false; };
    const listen = { playing: () => { setState("playing"); show(); }, pause: () => { if (!v.ended) setState("paused"); }, ended: () => { left.current = 0; place.current?.(0); setState("ended"); }, error: onError, timeupdate: onTime };
    for (const [name, f] of Object.entries(listen)) v.addEventListener(name, f);
    void load();
    return () => { on = false; for (const [name, f] of Object.entries(listen)) v.removeEventListener(name, f); hls?.destroy(); text.remove(); setSubtitles(null); v.removeAttribute("src"); v.load?.(); clearTimeout(timer.current); };
  }, [id, kind, attempt]);
  // Where the guest is, now and then, and when they leave.
  useEffect(() => {
    const tell = () => { if (left.current > 1) place.current?.(Math.floor(left.current)); };
    const timer = setInterval(tell, 30_000);
    return () => { clearInterval(timer); tell(); };
  }, [id]);

  const key = useRef<(name: string) => boolean>(() => false);
  key.current = (name) => {
    const v = video.current;
    if (isBack(name) || name === "Back") { close.current(); return true; }
    if (!v) return false;
    if (problem || state === "ended") {
      if (["Enter", "OK", "Select"].includes(name)) { if (problem) { setProblem(""); setState("opening"); setAttempt((n) => n + 1); } else close.current(); }
      return true;
    }
    if (SKIP[name]) {
      const s = v.seekable, end = s?.length ? s.end(s.length - 1) - 2 : v.currentTime;
      v.currentTime = Math.max(0, Math.min(end, v.currentTime + SKIP[name]));
    } else if (["Enter", "OK", "Select", "MediaPlayPause", "MediaPlay", "MediaPause", " "].includes(name)) {
      if (v.paused ? name !== "MediaPause" : name !== "MediaPlay") { if (v.paused) void v.play()?.catch(() => {}); else v.pause(); }
    } else if (subtitles && (name === "Subtitle" || name === "ClosedCaptionToggle")) {
      choose(subtitles.list[(subtitles.list.findIndex((s) => s.id === subtitles.now) + 1) % subtitles.list.length].id);
    } else return true; // channel keys and numbers do nothing here
    show();
    return true;
  };
  useEffect(() => {
    if (touch) return;
    const names: Record<number, string> = { 19: "MediaPause", 415: "MediaPlay", 10252: "MediaPlayPause", 412: "MediaRewind", 417: "MediaFastForward" };
    const handler = (e: KeyboardEvent) => { if (e.metaKey || e.ctrlKey || e.altKey) return; if (key.current(names[e.keyCode] ?? e.key)) { e.preventDefault(); e.stopPropagation(); } };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [touch]);

  const bar = !touch && (banner || state !== "playing" || !!problem);
  return <div className="earlier" data-touch={touch || undefined} role="dialog" aria-label={kind === "film" ? t("Film, {title}", { title }) : t("Earlier programme, {title}", { title })}>
    <video ref={video} controls={touch} playsInline />
    {touch && <div className="earlier__top"><strong>{title}</strong>{subtitles && <label>{t("Subtitles")} <select value={subtitles.now} onChange={(e) => choose(e.target.value)}>{subtitles.list.map((s) => <option key={s.id} value={s.id}>{subtitleName(s.name)}</option>)}</select></label>}<button type="button" onClick={onClose}>{t("Close")}</button></div>}
    {touch && problem && <p role="alert">{t(problem)}</p>}
    {bar && <div className="earlier__bar" role="status">
      <strong>{title}</strong>
      {problem ? <span>{t(problem)} {t("Press OK to try again, or Back to leave.")}</span> : state === "opening" ? <span>{t("Opening…")}</span> : state === "ended" ? <span>{t("That was the end. Press Back to return.")}</span> : <>
        <progress value={at.now} max={at.end || 1} aria-label={t("Position")} />
        <span>{state === "paused" ? t("Paused") + ", " : ""}{t("{now} of {end}", { now: time(at.now), end: time(at.end) })}{from ? ", " + from : ""}{subtitles && subtitles.now !== "off" ? ", " + t("Subtitles: {name}", { name: subtitleName(subtitles.list.find((s) => s.id === subtitles.now)!.name) }) : ""}</span>
        <small>{state === "paused" ? t("OK to play. Left and right skip 30 seconds, up and down skip 5 minutes.") : t("OK to pause. Left and right skip 30 seconds, up and down skip 5 minutes.")}</small></>}
    </div>}
  </div>;
}
