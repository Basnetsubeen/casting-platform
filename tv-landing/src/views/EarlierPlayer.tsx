import { useEffect, useRef, useState } from "react";
import type { IptvProgramme } from "../types/tvHome";
import { openEarlier } from "../utils/earlier";
import { isBack } from "../utils/mediaUrl";

const BANNER_MS = 5000;
const time = (s: number) => {
  const v = Math.max(0, Math.floor(s)), pad = (n: number) => String(n).padStart(2, "0");
  return (v >= 3600 ? Math.floor(v / 3600) + ":" + pad(Math.floor(v / 60) % 60) : Math.floor(v / 60)) + ":" + pad(v % 60);
};
const SKIP: Record<string, number> = { ArrowLeft: -30, MediaRewind: -30, ArrowRight: 30, MediaFastForward: 30, ArrowDown: -300, ArrowUp: 300 };

/** One earlier programme, full screen. `touch` is a guest's phone, with the phone's own controls. */
export function EarlierPlayer({ channel, programme, onClose, touch }: { channel: { id: string; name: string }; programme: IptvProgramme; onClose: () => void; touch?: boolean }) {
  const video = useRef<HTMLVideoElement>(null), close = useRef(onClose);
  close.current = onClose;
  const [state, setState] = useState<"opening" | "playing" | "paused" | "ended">("opening"), [problem, setProblem] = useState("");
  const [at, setAt] = useState({ now: 0, end: 0 }), [banner, setBanner] = useState(true), [attempt, setAttempt] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(), left = useRef(0);
  const show = () => { setBanner(true); clearTimeout(timer.current); timer.current = setTimeout(() => setBanner(false), BANNER_MS); };

  useEffect(() => {
    const v = video.current!;
    let on = true, second = false, hls: { destroy(): void } | null = null;
    const failed = (error?: Error) => {
      if (!on) return;
      hls?.destroy(); hls = null;
      // Once by itself, with a new ticket and from the same place.
      if (!second && !error) { second = true; void load(); return; }
      setProblem(error?.message || "This programme can’t be played right now.");
    };
    const load = async () => {
      try {
        const url = await openEarlier(channel.id, programme.startsAt);
        if (!on) return;
        const native = v.canPlayType("application/vnd.apple.mpegurl");
        const Hls = native !== "probably" && typeof MediaSource !== "undefined" ? await import("hls.js").then((m) => m.default).catch(() => null) : null;
        if (!on) return;
        const resume = () => { if (left.current > 1) v.currentTime = left.current; void v.play?.()?.catch(() => {}); };
        if (Hls?.isSupported()) {
          const h = new Hls({ startPosition: left.current });
          hls = h;
          h.on(Hls.Events.ERROR, (_e, data) => { if (data.fatal && hls === h) failed(); });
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
    const listen = { playing: () => { setState("playing"); show(); }, pause: () => { if (!v.ended) setState("paused"); }, ended: () => setState("ended"), error: onError, timeupdate: onTime };
    for (const [name, f] of Object.entries(listen)) v.addEventListener(name, f);
    void load();
    return () => { on = false; for (const [name, f] of Object.entries(listen)) v.removeEventListener(name, f); hls?.destroy(); v.removeAttribute("src"); v.load?.(); clearTimeout(timer.current); };
  }, [channel.id, programme.startsAt, attempt]);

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
  return <div className="earlier" data-touch={touch || undefined} role="dialog" aria-label={"Earlier programme, " + programme.title}>
    <video ref={video} controls={touch} playsInline />
    {touch && <div className="earlier__top"><strong>{programme.title}</strong><button type="button" onClick={onClose}>Close</button></div>}
    {touch && problem && <p role="alert">{problem}</p>}
    {bar && <div className="earlier__bar" role="status">
      <strong>{programme.title}</strong>
      {problem ? <span>{problem} Press OK to try again, or Back to leave.</span> : state === "opening" ? <span>Opening…</span> : state === "ended" ? <span>That was the end. Press Back to return to the guide.</span> : <>
        <progress value={at.now} max={at.end || 1} aria-label="Position" />
        <span>{state === "paused" ? "Paused, " : ""}{time(at.now)} of {time(at.end)}, {channel.name}</span>
        <small>{state === "paused" ? "OK to play" : "OK to pause"}. Left and right skip 30 seconds, up and down skip 5 minutes.</small></>}
    </div>}
  </div>;
}
