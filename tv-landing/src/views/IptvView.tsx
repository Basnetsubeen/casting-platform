import { t } from "../i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import type { IptvChannel, IptvGuide, IptvProgramme } from "../types/tvHome";
import { API_BASE } from "../utils/apiBase";
import { fetchWithTimeout } from "../utils/fetchWithTimeout";
import { isBack } from "../utils/mediaUrl";
import { report, WATCHING_MS } from "../utils/playbackReport";
import { unlockHeader } from "../utils/liveUnlock";
import { useLiveData } from "../utils/useLiveData";
import { getTuner, type Tuner } from "../tuner";
import { behindText, useShift } from "../utils/useShift";
import { subtitleName, useChoice } from "../utils/sound";
import { getHlsTuner } from "../tuner/hls";
import { tileHref } from "../utils/theme";
import { CastBrandIcon } from "../components/NavIcons";
import "./guide.css";
import { useProgramme } from "./useProgramme";
import { EarlierPlayer } from "./EarlierPlayer";
import { usePin } from "./usePin";
import { formatTime } from "./ProgrammeSchedule";
import type { TileViewProps } from "../components/TileFrame";

const DIGIT_WINDOW_MS = 1500;
const BANNER_MS = 5000;
type Phase = "list" | "tuning" | "playing" | "unavailable";
type Reason = "tune_failed" | "no_signal";
type Source = "primary" | "backup";

async function getJson<T>(path: string): Promise<T> {
  const res = await fetchWithTimeout(`${API_BASE}${path}`, { headers: unlockHeader() }, 10_000);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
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
  // Samsung sends numbers for its play, pause and skip keys.
  const media = ({ 19: "MediaPause", 415: "MediaPlay", 10252: "MediaPlayPause", 412: "MediaRewind", 417: "MediaFastForward" } as Record<number, string>)[e.keyCode];
  if (media) return media;
  return e.key === "PageUp" ? "ChannelUp" : e.key === "PageDown" ? "ChannelDown" : e.key;
}

export function IptvView({
  hls,
  tuner = hls ? getHlsTuner() : getTuner(),
  castTile,
  ...frame
}: TileViewProps & {
  hls?: boolean;
  tuner?: Tuner & { lastMessage?: string | null };
  castTile?: TileViewProps["tile"];
}) {
  const cast = useRef<HTMLAnchorElement>(null);
  const scope = "?room=" + encodeURIComponent(frame.roomNumber) + (frame.tv ? "&tv=" + encodeURIComponent(frame.tv) : "");
  const [unlocked, setUnlocked] = useState("");
  const lineup = useLiveData(
    () =>
      hls
        ? // The appliance lineup has no sources: the channel id is what gets tuned.
          getJson<{ id: string; number: number; name: string; kind: "TV" | "RADIO"; category?: string | null; locked?: boolean }[]>(
            "/api/iptv/hls/channels" + scope,
          ).then((rows) =>
            rows.map((r): IptvChannel => ({ ...r, source: r.id, backupSource: null, preferred: "primary" })),
          )
        : getJson<IptvChannel[]>("/api/iptv/channels" + scope),
    30_000,
    [scope, hls, unlocked],
  );
  const guide = useLiveData(() => getJson<IptvGuide>((hls ? "/api/iptv/hls/guide" : "/api/iptv/guide") + scope), 30_000, [scope, hls, unlocked]);
  const [filter, setFilter] = useState("All");
  const all = useMemo(() => [...(lineup.data ?? [])].sort((a, b) => a.number - b.number), [lineup.data]);
  const groups = useMemo(() => [...new Set(all.flatMap((c) => c.category ?? []))].slice(0, 6), [all]);
  const channels = useMemo(
    () => {
      const shown = all.filter((c) => filter === "All" || c.kind === filter || "group:" + c.category === filter);
      return shown.length ? shown : all; // the hotel removed the group while it was open
    },
    [all, filter],
  );
  const [time, setTime] = useState(Date.now);
  const [sleep, setSleep] = useState<{ minutes: number; end: number } | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const tick = () => setTime(Date.now());
    const timer = setInterval(tick, 10000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  const reportEvent = (body: Parameters<typeof report>[0]) => {
    if (!tuner.preview) report(body);
  };

  const [phase, setPhase] = useState<Phase>("list");
  const [current, setCurrent] = useState<IptvChannel | null>(null);
  const [rawFocus, setFocus] = useState(0);
  // The lineup refreshes under us and can shrink: never point past its end.
  const focus = Math.max(0, Math.min(rawFocus, channels.length - 1));
  const [banner, setBanner] = useState(false);
  const [earlier, setEarlier] = useState<{ channel: IptvChannel; item: IptvProgramme } | null>(null);
  const bannerTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [shift, readShift] = useShift(tuner, phase === "playing");
  const [sound, chooseSound] = useChoice(tuner.sound, phase === "playing");
  const [subtitles, chooseSubtitles] = useChoice(tuner.subtitles, phase === "playing");
  const [typed, setTyped] = useState("");
  const box = useRef<HTMLDivElement>(null);
  // One attempt: the sources to try in order, and which one is on the air.
  const attempt = useRef<{ channel: IptvChannel; order: Source[]; i: number } | null>(null);
  const phaseRef = useRef<Phase>("list");
  const digits = useRef({ text: "", timer: undefined as ReturnType<typeof setTimeout> | undefined });
  const setPhaseBoth = (p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  };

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

  const clearDigits = () => {
    clearTimeout(digits.current.timer);
    digits.current.text = "";
    setTyped("");
  };
  const start = (channel: IptvChannel, first = channel.preferred) => {
    clearDigits();
    setNotice("");
    pin.ask(channel.locked ? channel : null);
    if (channel.locked) return;
    const inFilter = channels.findIndex((c) => c.id === channel.id);
    setFocus(
      inFilter >= 0
        ? inFilter
        : Math.max(
            0,
            all.findIndex((c) => c.id === channel.id),
          ),
    );
    const order: Source[] = !channel.backupSource
      ? ["primary"]
      : first === "backup"
        ? ["backup", "primary"]
        : ["primary", "backup"];
    attempt.current = { channel, order, i: 0 };
    setCurrent(channel);
    flashBanner();
    setPhaseBoth("tuning");
    tuneCurrent();
  };

  const pin = usePin((channel, token) => { setUnlocked(token); start(channel); });

  const programme = useProgramme(all, guide.data, time, phase === "playing" ? current?.id : undefined, channel => {
    if (!channels.some(c => c.id === channel.id)) setFilter("All");
    start(channel);
  }, tuner.preview ? undefined : (channel, item) => { leavePlayback(); setEarlier({ channel, item }); }, scope);

  const leavePlayback = () => {
    clearDigits();
    clearTimeout(bannerTimer.current);
    setBanner(false);
    tuner.stop();
    attempt.current = null;
    setCurrent(null);
    setPhaseBoth("list");
  };

  useEffect(() => {
    if (!sleep) return;
    const finish = () => {
      if (Date.now() < sleep.end) return;
      programme.reset();
      setSleep(null);
      leavePlayback();
      setNotice("Sleep timer finished");
    };
    const timer = setTimeout(finish, Math.max(0, sleep.end - Date.now()));
    document.addEventListener("visibilitychange", finish);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", finish);
    };
  }, [sleep, tuner]);

  const cycleSleep = () => {
    setNotice("");
    const minutes = [15, 30, 60, 90].find((v) => v > (sleep?.minutes ?? 0));
    setTime(Date.now());
    setSleep(minutes ? { minutes, end: Date.now() + minutes * 60000 } : null);
  };

  const step = (d: 1 | -1) => {
    if (!channels.length) return;
    const from = pin.asking ?? current;
    const at = from ? channels.findIndex((c) => c.id === from.id) : focus;
    start(channels[(at + d + channels.length) % channels.length]);
  };

  const selected = channels[focus];
  const listings = guide.data;
  const hasSchedule = selected && listings?.[selected.id]?.some(p => Date.parse(p.endsAt) > time);
  function openSchedule() {
    clearDigits();
    programme.show(selected.id);
  }

  /** Returns whether the key was used. */
  const onKey = (key: string): boolean => {
    if (key === "OK" || key === "Select") key = "Enter";
    if (pin.key(key) || programme.key(key)) return true;
    const tools = Array.from(toolbar.current?.querySelectorAll<HTMLElement>("a,button:not(:disabled)") ?? []).filter(
      (el) => !el.closest("[hidden]"),
    );
    const tool = tools.indexOf(document.activeElement as HTMLElement);
    if (/^(Digit)?\d$/.test(key)) {
      const d = digits.current;
      d.text = (d.text + key.slice(-1)).slice(-4);
      setTyped(d.text);
      flashBanner();
      clearTimeout(d.timer);
      d.timer = setTimeout(() => {
        const number = d.text;
        const picked = keyRef.current.all.find((c) => c.number === Number(number));
        d.text = "";
        setTyped("");
        if (picked) {
          if (!keyRef.current.channels.includes(picked)) setFilter("All");
          keyRef.current.start(picked);
        } else {
          setTyped(t("Channel {n} isn’t in this lineup", { n: number }));
          d.timer = setTimeout(() => setTyped(""), 2500);
        }
      }, DIGIT_WINDOW_MS);
    } else if (key === "ChannelUp") step(1);
    else if (key === "ChannelDown") step(-1);
    else if (isBack(key) || key === "Back") {
      clearDigits();
      if (phase === "list") document.querySelector<HTMLAnchorElement>("a.tv-sub-back")?.click();
      else leavePlayback();
    } else if (phase === "unavailable" && key === "Enter") {
      if (
        document.activeElement instanceof HTMLElement &&
        document.activeElement.closest(".air-out, .air-head")
      ) {
        document.activeElement.click();
        return true;
      }
      if (current) start(current);
    } else if (phase === "playing" && subtitles && (key === "Subtitle" || key === "ClosedCaptionToggle" || (key === "ArrowUp" && !shift?.behind && !shift?.paused))) {
      chooseSubtitles(subtitles.list[(subtitles.list.findIndex((s) => s.id === subtitles.now) + 1) % subtitles.list.length].id);
      flashBanner();
    } else if (phase === "playing" && sound && (key === "ArrowDown" || key === "MediaAudioTrack")) {
      chooseSound(sound.list[(sound.list.findIndex((s) => s.id === sound.now) + 1) % sound.list.length].id);
      flashBanner();
    } else if (phase === "playing" && shift && tuner.shift && (/^(Media(PlayPause|Play|Pause|Rewind|FastForward)|Arrow(Left|Right|Up))$/.test(key) || (key === "Enter" && (banner || shift.paused)))) {
      const s = tuner.shift;
      if (key === "ArrowLeft" || key === "MediaRewind") s.skip(-30);
      else if (key === "ArrowRight" || key === "MediaFastForward") s.skip(30);
      else if (key === "ArrowUp") { if (!shift.behind && !shift.paused) return false; s.live(); }
      else if (!(key === "MediaPlay" && !shift.paused) && !(key === "MediaPause" && shift.paused)) s.toggle();
      readShift();
      flashBanner();
    } else if ((phase === "playing" || phase === "tuning") && key === "Enter") {
      if (document.activeElement instanceof HTMLElement && document.activeElement.closest(".air-preview"))
        document.activeElement.click();
      else flashBanner();
    } else if (phase === "list" && tool >= 0) {
      if (key === "Enter") tools[tool].click();
      else if (key === "ArrowDown") box.current?.querySelector<HTMLElement>(`[data-i="${focus}"]`)?.focus();
      else if (key === "ArrowLeft" || key === "ArrowRight")
        tools[(tool + (key === "ArrowLeft" ? -1 : 1) + tools.length) % tools.length].focus();
      else return false;
    } else if (phase === "list" && hasSchedule && (key === "ArrowRight" || key === "Info")) {
      openSchedule();
    } else if (
      phase === "list" &&
      (key === "ArrowLeft" || key === "ArrowRight" || (key === "ArrowUp" && focus === 0))
    ) {
      (key === "ArrowRight"
        ? tools.find((t) => t.tagName === "BUTTON")
        : (cast.current ?? tools[0])
      )?.focus();
    } else if (phase === "unavailable" && key.startsWith("Arrow")) {
      const actions = Array.from(document.querySelectorAll<HTMLButtonElement>(".air-out button"));
      const index = actions.indexOf(document.activeElement as HTMLButtonElement);
      const delta = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
      actions[index < 0 ? 0 : (index + delta + actions.length) % actions.length]?.focus();
    } else if (phase === "list" && channels.length) {
      if (key === "ArrowUp") setFocus(Math.max(focus - 1, 0));
      else if (key === "ArrowDown") setFocus(Math.min(focus + 1, channels.length - 1));
      else if (key === "Enter") start(channels[focus]);
      else return false;
    } else return false;
    return true;
  };

  // Listeners registered once read the latest closures through this ref.
  const keyRef = useRef({ onKey, channels, all, start });
  keyRef.current = { onKey, channels, all, start };

  useEffect(
    () =>
      tuner.subscribe((e) => {
        if (e.type === "key") return void keyRef.current.onKey(e.key);
        const a = attempt.current;
        if (e.type === "recovered") {
          if (a && phaseRef.current === "playing") {
            const source = a.order[a.i];
            if (e.source === (source === "backup" ? a.channel.backupSource : a.channel.source))
              reportEvent({event:"recovered", channelId:a.channel.id, source, evidence:e.evidence, elapsedMs:e.elapsedMs});
          }
          return;
        }
        // A late answer for an abandoned tune is ignored; a stream that dies while playing (the HLS tuner gave up recovering) is not.
        if (!a || !(phaseRef.current === "tuning" || (phaseRef.current === "playing" && e.type === "failed")))
          return;
        const source = a.order[a.i];
        // A tuner that names the source it answered for must not have a stale answer applied to the channel now on air.
        if (e.source && e.source !== (source === "backup" ? a.channel.backupSource : a.channel.source))
          return;
        if (e.type === "playing") {
          reportEvent({ event: "started", retried:e.retried, traceId: e.traceId, channelId: a.channel.id, source });
          flashBanner();
          return setPhaseBoth("playing");
        }
        reportEvent({ event: "source_error", channelId: a.channel.id, source, reason: e.reason });
        if (a.i + 1 < a.order.length) {
          a.i++;
          reportEvent({ event: "fallback", channelId: a.channel.id, source: a.order[a.i], reason: e.reason });
          setPhaseBoth("tuning");
          tuneCurrent();
        } else {
          reportEvent({ event: "unavailable", traceId: e.traceId, channelId: a.channel.id, source, reason: e.reason });
          tuner.stop();
          clearTimeout(bannerTimer.current);
          setPhaseBoth("unavailable");
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }),
    [tuner],
  );

  // A home shortcut is a one-shot request for a published programme, never a source URL.
  // Do not surprise a guest with a late tune after a retry, manual input or schedule change.
  const shortcut = useRef(new URLSearchParams(window.location.search));
  useEffect(() => {
    const request = shortcut.current;
    if (!request.has("watch")) return;
    const clear = () => {
      request.delete("watch");
      request.delete("starts");
      window.history.replaceState(window.history.state, "", "?" + request.toString());
    };
    if (phase !== "list" || lineup.failing || guide.failing || request.get("preview") === "1") {
      clear();
      return;
    }
    if (!lineup.data || !guide.data) {
      window.addEventListener("keydown", clear, { once: true });
      window.addEventListener("pointerdown", clear, { once: true });
      return () => {
        window.removeEventListener("keydown", clear);
        window.removeEventListener("pointerdown", clear);
      };
    }
    const channel = all.find(c => c.id === request.get("watch") && c.kind === "TV");
    const listing = channel && nowNext(guide.data[channel.id], Date.now()).now;
    const valid = listing && listing.startsAt === request.get("starts");
    clear();
    if (channel && valid) start(channel);
    else setNotice("The programme has changed. Choose a channel.");
  }, [lineup, guide, phase]);

  // Leaving the screen releases the tuner.
  useEffect(
    () => () => {
      tuner.stop();
      clearTimeout(digits.current.timer);
      clearTimeout(bannerTimer.current);
    },
    [tuner],
  );

  // Reconcile an on-air channel with a newly published lineup. A network
  // error retains the last good lineup. Only a successful refresh can withdraw it.
  useEffect(() => {
    const active = attempt.current;
    if (!active || !lineup.data) return;
    const next = lineup.data.find(c => c.id === active.channel.id);
    if (!next) {
      leavePlayback();
      setFilter("All");
      setFocus(0);
      setNotice("The lineup changed. Choose another channel.");
      return;
    }
    // The PIN ran out while this was on. Let it finish: the next change of channel asks again.
    if (next.locked) return;
    const old = active.channel;
    const sourceChanged = old.source !== next.source || old.backupSource !== next.backupSource;
    const unavailable = phaseRef.current === "unavailable";
    const source = active.order[active.i];
    const redirect = next.switchTo && next.switchTo !== old.switchTo && next.backupSource && !tuner.preview && !hls;
    if (redirect && phaseRef.current === "playing" && next.switchTo !== source && !sourceChanged) {
      // Consume the transition once. If the alternative fails, try the original
      // source once, then wait for fresh evidence instead of flapping on every poll.
      reportEvent({ event: "source_error", channelId: next.id, source, reason: "no_signal" });
      reportEvent({ event: "fallback", channelId: next.id, source: next.switchTo!, reason: "no_signal" });
      start(next, next.switchTo);
    } else if (sourceChanged || (unavailable && (redirect || old.preferred !== next.preferred))) {
      // A repaired or replaced feed should work without a guest re-entering the guide.
      // Leave healthy streams alone on preference-only changes.
      start(next);
    } else {
      active.channel = next;
      setCurrent(next);
    }
  }, [lineup.data]);

  // A native tuner only needs its own feed decision between full lineup
  // refreshes. Discard late replies after channel changes or a failed tune.
  useEffect(() => {
    const id=current?.signalId;
    if (!id || hls || tuner.preview || phase!=="playing" || !current.backupSource) return;
    let cancelled=false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const active=attempt.current;
      if (!active || active.channel.signalId!==id) return;
      try {
        const res=await fetchWithTimeout(API_BASE+"/api/iptv/signal/"+encodeURIComponent(id),undefined,2500);
        if (res.status===404) {
          // The same handle can become valid again after a lineup refresh.
          if (!cancelled) timer=setTimeout(poll,10000);
          return;
        }
        if (res.ok) {
          const {switchTo}=await res.json() as {switchTo?:Source};
          if (cancelled || active!==attempt.current || phaseRef.current!=="playing" || active.channel.signalId!==id) return;
          if (switchTo!==undefined && switchTo!=="primary" && switchTo!=="backup") return;
          const source=active.order[active.i];
          const old=active.channel.switchTo;
          active.channel={...active.channel,switchTo};
          if (switchTo && switchTo!==old && switchTo!==source) {
            reportEvent({event:"source_error",channelId:active.channel.id,source,reason:"no_signal"});
            reportEvent({event:"fallback",channelId:active.channel.id,source:switchTo,reason:"no_signal"});
            start(active.channel,switchTo);
            return;
          }
        }
      } catch { /* keep playing through a monitoring outage */ }
      if (!cancelled) timer=setTimeout(poll,1500);
    };
    void poll();
    return ()=>{ cancelled=true;clearTimeout(timer); };
  },[current?.signalId,phase,hls,tuner]);

  useEffect(() => {
    if (phase !== "playing" || !current) return;
    const timer = setInterval(() => reportEvent({ event: "watching", channelId: current.id, source: attempt.current?.order[attempt.current.i] ?? "primary" }), WATCHING_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, current?.id]);

  // The tuner paints below the page while a channel is on.
  useEffect(() => {
    document.body.classList.toggle("iptv-live", phase === "tuning" || phase === "playing");
    return () => document.body.classList.remove("iptv-live");
  }, [phase]);

  useEffect(() => {
    if (!programme.panel && !pin.asking && phase === "list" && !toolbar.current?.contains(document.activeElement))
      box.current?.querySelector<HTMLElement>(`[data-i="${focus}"]`)?.focus();
  }, [focus, phase, channels.length, !!programme.panel, !!pin.asking]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.repeat && ["Enter", "OK", "Select"].includes(e.key)) { e.preventDefault(); return; }
      if (keyRef.current.onKey(keyName(e))) e.preventDefault();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const typedBanner = typed && (
    <p className="iptv-live-banner" role="status">
      {typed}
    </p>
  );
  const sleepLabel = sleep ? Math.max(1, Math.ceil((sleep.end - time) / 60000)) : 0;
  const back =
    "?view=tv&room=" +
    encodeURIComponent(frame.roomNumber) +
    (frame.tv ? "&tv=" + encodeURIComponent(frame.tv) : "");
  if (earlier) return <EarlierPlayer channel={earlier.channel} programme={earlier.item} onClose={() => setEarlier(null)} />;
  if (phase === "tuning" || phase === "playing") {
    return (
      <>
        {pin.panel || programme.panel}
        {tuner.preview && (
          <div className="air-preview">
            <Signal radio={current?.kind === "RADIO"} />
            <small>Browser preview · Room {frame.roomNumber}</small>
            <strong>{current?.name}</strong>
            <span>Live TV plays on the hotel TV</span>
            <div>
              <button onClick={() => step(-1)}>− Channel</button>
              <button onClick={leavePlayback}>{t("Back to guide")}</button>
              <button onClick={() => step(1)}>+ Channel</button>
            </div>
          </div>
        )}
        {!typed && (banner || phase === "tuning" || shift?.paused) && (
          <p className="iptv-live-banner" role="status">
            {current?.number} {current?.name}
            {phase === "tuning" ? " · " + t("Tuning…") : ""}
            {attempt.current?.order[attempt.current.i] === "backup" ? " · " + t("Backup feed") : ""}
            {sleep ? " · " + t("Sleep in {n} min", { n: sleepLabel }) : ""}
            {shift && <span className="live-shift">
              <b>{behindText(shift)}</b>
              <small>{shift.paused ? t("OK to play. Left and right skip 30 seconds.") : t("OK to pause. Left and right skip 30 seconds.")}{shift.behind || shift.paused ? " " + t("Up for live.") : ""}</small>
            </span>}
            {sound && <span className="live-shift">
              <b>{t("Sound: {name}", { name: sound.list.find((s) => s.id === sound.now)?.name ?? "" })}</b>
              <small>{t("Down for another language.")}</small>
            </span>}
            {subtitles && <span className="live-shift">
              <b>{t("Subtitles: {name}", { name: subtitleName(subtitles.list.find((s) => s.id === subtitles.now)!.name) })}</b>
              {!shift?.behind && !shift?.paused && <small>{subtitles.now === "off" ? t("Up for subtitles.") : t("Up to change subtitles.")}</small>}
            </span>}
          </p>
        )}
        {typedBanner}
      </>
    );
  }

  const featured = selected && nowNext(listings?.[selected.id], time);
  const hasTimes = channels.some((c) => listings?.[c.id]?.length);
  const radio = selected?.kind === "RADIO";
  return (
    <div className="air" data-motion={frame.theme.motion !== false} data-radio={radio}>
      {pin.panel || programme.panel}
      {typedBanner}
      <header ref={toolbar}>
        <div className="air-head">
          <a className="tv-sub-back" href={back}>
            ‹ {t("TV home")}
          </a>
          <h1>{t(frame.tile.label)}</h1>
          <span className="air-room">{t("Room {room}", { room: frame.roomNumber })}</span>
          {castTile && (
            <a className="live-cast" ref={cast} href={tileHref(castTile, frame.roomNumber, frame.tv)}>
              <CastBrandIcon size={24} /> {t("Cast to this TV")}
            </a>
          )}
          <time>{formatTime(time)}</time>
        </div>
        <div className="air-tools" hidden={phase !== "list"}>
          {(["All", "TV", "RADIO"] as const).map((k) => (
            <button
              key={k}
              aria-pressed={filter === k}
              onClick={() => {
                setFocus(0);
                setFilter(k);
              }}
            >
              {k === "RADIO" ? t("Radio") : k === "TV" ? t("TV") : t("All channels")}{" "}
              <span>{k === "All" ? all.length : all.filter((c) => c.kind === k).length}</span>
            </button>
          ))}
          {groups.map((g) => (
            <button key={g} aria-pressed={filter === "group:" + g} onClick={() => { setFocus(0); setFilter("group:" + g); }}>
              {g} <span>{all.filter((c) => c.category === g).length}</span>
            </button>
          ))}
          {hasSchedule && (
            <button onClick={openSchedule}>{t("Schedule")}</button>
          )}
          <button
            className="air-sleep"
            onClick={cycleSleep}
            title={t("Stop playback and return to the guide after 15, 30, 60 or 90 minutes")}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
              <path d="M10 3a9 9 0 1 0 11 11A8 8 0 0 1 10 3Z" />
            </svg>
            {t("Sleep timer: {time}", { time: sleepLabel ? t("{n} min", { n: sleepLabel }) : t("Off") })}
          </button>
        </div>
      </header>
      {phase === "unavailable" ? (
        <section className="air-out">
          <p role="alert">{t(tuner.lastMessage || "This channel isn't available right now.")}</p>
          <button onClick={() => current && start(current)}>{t("Try again")}</button>{" "}
          <button onClick={leavePlayback}>{t("Back to guide")}</button>
        </section>
      ) : (
        <>
          <section className="air-feature">
            <Signal radio={radio} />
            {selected && (
              <div key={selected.id} className="air-caption">
                <small>
                  {radio ? t("Radio") : t("Television")} &nbsp; / &nbsp; CH{" "}
                  {String(selected.number).padStart(2, "0")}
                </small>
                <h2>{featured?.now?.title || selected.name}</h2>
                {featured?.now && (
                  <div>
                    {selected.name} · {formatTime(featured.now.startsAt)} – {formatTime(featured.now.endsAt)}
                  </div>
                )}
                <button onClick={() => start(selected)} tabIndex={-1}>
                  ▶ &nbsp; {radio ? t("Listen now") : t("Watch now")}
                </button>
              </div>
            )}
          </section>
          <div className="air-info" role="status">
            {(notice && t(notice)) ||
              (lineup.failing
                ? lineup.data
                  ? t("Reconnecting. Showing saved channels")
                  : t("Live TV isn't available right now.")
                : !lineup.data
                  ? t("Loading channels…")
                  : !channels.length
                    ? all.length
                      ? t("No channels in this category.")
                      : hls
                        ? t("Live TV isn't available on this TV yet.")
                        : t("No channels are available right now.")
                    : guide.failing
                      ? t("Refreshing programme information…")
                      : hasTimes
                        ? programme.label || t("Programme guide") + (hasSchedule ? " · → " + t("Schedule") : "")
                        : t("Programme times unavailable"))}
            <span>↑ ↓ {t("Browse")}　 OK {t("Select")}　 0–9 {t("Tune")}</span>
          </div>
          {!!channels.length && (
            <div ref={box} className="air-body">
              {hasTimes && (
                <div className="air-columns">
                  <span>{t("Channel")}</span>
                  <span>{t("On now")}</span>
                  <span>{t("Up next")}</span>
                </div>
              )}
              <ul className="air-list" aria-label={t("Channel lineup")}>
                {channels.map((c, i) => {
                  const { now, next } = nowNext(listings?.[c.id], time);
                  return (
                    <li key={c.id}>
                      <button
                        type="button"
                        className="air-row"
                        aria-current={focus === i}
                        data-i={i}
                        tabIndex={focus === i ? 0 : -1}
                        onFocus={() => setFocus(i)}
                        onClick={() => start(c)}
                      >
                        <span>
                          <b>{String(c.number).padStart(2, "0")}</b>
                          {c.name}{c.locked && <em className="air-lock">PIN</em>}
                        </span>
                        {hasTimes ? (
                          <>
                            <span>
                              {now ? (
                                <>
                                  {now.title}
                                  <progress
                                    value={time - Date.parse(now.startsAt)}
                                    max={Date.parse(now.endsAt) - Date.parse(now.startsAt)}
                                  />
                                </>
                              ) : (
                                "—"
                              )}
                            </span>
                            <span>
                              {next ? (
                                <>
                                  {formatTime(next.startsAt)} · {next.title}
                                </>
                              ) : (
                                "—"
                              )}
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="air-type">{c.kind === "RADIO" ? t("Radio") : t("TV")}</span>
                            <span className="air-indicator" aria-hidden>
                              {focus === i ? (
                                <>
                                  {Array.from({ length: 9 }, (_, j) => (
                                    <i key={j} style={{ animationDelay: -j * 0.13 + "s" }} />
                                  ))}
                                </>
                              ) : (
                                "›"
                              )}
                            </span>
                          </>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// Decorative spectrum. No stream is opened until a guest selects a channel.
function Signal({ radio }: { radio: boolean }) {
  return (
    <svg aria-hidden className="air-signal" viewBox="0 0 800 300" preserveAspectRatio="none">
      <defs>
        <linearGradient id="spectrum">
          <stop stopColor="#6e61ff" stopOpacity="0" />
          <stop offset=".34" stopColor={radio ? "#06cfcb" : "#7462ff"} />
          <stop offset=".68" stopColor={radio ? "#bbfa66" : "#ff64cd"} />
          <stop offset="1" stopColor={radio ? "#5e93ff" : "#ffab58"} />
        </linearGradient>
      </defs>
      {[0, 1, 2].map((group) => (
        <g key={group} stroke="url(#spectrum)" fill="none">
          {Array.from({ length: 15 }, (_, i) => {
            const n = i + group * 15;
            return (
              <path
                key={n}
                d={`M0 ${220 - n * 2}C190 ${30 + n * 5} 225 ${350 - n * 9} 390 ${153 + n * 2}S560 ${-65 + n * 6} 830 ${132 + n * 2.8}`}
              />
            );
          })}
        </g>
      ))}
    </svg>
  );
}
