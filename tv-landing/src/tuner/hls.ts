import { t } from "../i18n";
// Samsung / Android TV: the appliance repackages multicast into HLS; this plays it in a full-screen <video>.
import { report } from "../utils/playbackReport";
import { mediaProgress } from "../utils/mediaProgress";
import { API_BASE } from "../utils/apiBase";
import { unlockHeader } from "../utils/liveUnlock";
import { rememberSound, wantedSound } from "../utils/sound";
import { SubtitleLayer } from "./subtitles";
import type { Sound, SoundChoice, TimeShift, Tuner, TunerEvent } from "./types";

const TUNE_TIMEOUT_MS = 10_000;
const CONVERTED_TIMEOUT_MS = 20_000; // a converted channel needs longer for its first segment
// Allow primary and backup attempts (up to 12 s and 15 s), worker shutdown and player startup.
const FALLBACK_TIMEOUT_MS = 32_000;
const APPLIANCE_TIMEOUT_MS = 20 * 60_000;
const HEALTHY_TICKS = 60; // one minute of actual playback earns another recovery
// A player stays about three segments behind on purpose. Up to here a picture counts as live.
const LIVE_GAP = 14;
const HOLD_MS = 20_000; // a paused player may stop asking for the playlist, and the appliance would end the channel
/** POST /api/iptv/watch -> an absolute playlist URL. A 503 carries a message for the guest. */
type Ticket = string | { url: string; kind?: "TV" | "RADIO"; traceId?: string; recovery?: boolean; converted?: boolean; hasFallback?: boolean; rewind?: number; sounds?: Sound[]; sound?: string; subtitles?: Sound[] };
async function watchTicket(channelId: string, measure: boolean, roomTv:boolean): Promise<Ticket> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8500);
  const headers:Record<string,string>={"Content-Type":"application/json",...(roomTv && unlockHeader())};
  const res = await fetch(`${API_BASE}/api/iptv/watch${measure ? "?measure=1" : ""}`, { method: "POST", headers, redirect:"error",
    signal: controller.signal, body: JSON.stringify({ channelId, sound: wantedSound() }) }).finally(() => clearTimeout(timeout));
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw Object.assign(new Error(body?.message ?? `HTTP ${res.status}`), { status: res.status });
  }
  const { url, kind, traceId, recovery, converted, hasFallback, rewind, sounds, sound, subtitles } = await res.json();
  return { url: API_BASE + url, kind, traceId, recovery, converted, hasFallback: hasFallback === true, rewind, sounds, sound, subtitles };
}

export function createHlsTuner(opts: { fetchTicket?: (channelId: string) => Promise<Ticket>; mount?: HTMLElement; controls?: boolean; roomTv?:boolean } = {}): Tuner & { lastMessage: string | null } {
  const listeners = new Set<(e: TunerEvent) => void>();
  const emit = (e: TunerEvent) => listeners.forEach((cb) => cb(e));
  let generation = 0; // a late answer for an abandoned tune must not reach the screen
  let timer: ReturnType<typeof setTimeout> | undefined; // tune or recovery deadline
  let watchdog: ReturnType<typeof setInterval> | undefined;
  let video: HTMLVideoElement | null = null;
  let hls: { destroy(): void; stopLoad(): void } | null = null;
  let abandon: (()=>void) | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let notice: HTMLElement | undefined;
  let rewind = 0; // minutes the hotel lets a guest go back; 0 is off
  let paused = false; // the guest paused on purpose, so a still picture is not a fault
  let hold: ReturnType<typeof setInterval> | undefined;
  let heldUrl: string | undefined;
  let heard: { list: Sound[]; now: string } | null = null;
  let words: SubtitleLayer | undefined;
  const subtitles: SoundChoice = { read: () => words?.read() ?? null, choose: (id) => words?.choose(id) };
  let changeSound: (() => void) | undefined; // for the channel on screen
  let changing: ReturnType<typeof setTimeout> | undefined;
  const sound: SoundChoice = {
    read: () => heard,
    choose(id) {
      if (!heard || heard.now === id || !heard.list.some((s) => s.id === id)) return;
      heard = { ...heard, now: id };
      rememberSound(id);
      // A guest stepping through the languages loads only the last one.
      clearTimeout(changing);
      changing = setTimeout(() => changeSound?.(), 600);
    },
  };
  const range = () => {
    const s = video?.seekable;
    return rewind && video && s?.length ? { v: video, start: s.start(0), end: Math.max(s.start(0), s.end(s.length - 1) - LIVE_GAP) } : null;
  };
  const resume = () => { paused = false; clearInterval(hold); void video?.play?.()?.catch(() => {}); };
  const shift: TimeShift = {
    read() {
      const r = range();
      if (!r) return null;
      const behind = Math.round(r.end - r.v.currentTime);
      return { paused, behind: behind > 6 ? behind : 0, back: Math.max(0, Math.round(r.v.currentTime - r.start)) };
    },
    toggle() {
      const r = range();
      if (!r) return;
      if (paused) {
        // It was paused for longer than the appliance keeps: go on from the oldest picture there is.
        if (r.v.currentTime < r.start) r.v.currentTime = r.start + 2;
        return resume();
      }
      paused = true;
      r.v.pause();
      clearInterval(hold);
      const until = Date.now() + rewind * 60_000;
      hold = setInterval(() => { if (Date.now() > until || !heldUrl) clearInterval(hold); else void fetch(heldUrl).catch(() => {}); }, HOLD_MS);
    },
    skip(seconds) {
      const r = range();
      if (r) r.v.currentTime = Math.min(r.end, Math.max(r.start + 2, r.v.currentTime + seconds));
    },
    live() {
      const r = range();
      if (!r) return;
      r.v.currentTime = r.end;
      resume();
    },
  };
  const clearReconnect = () => { clearTimeout(retry); notice?.remove(); notice = undefined; };
  const clearTimers = () => { clearReconnect(); clearTimeout(silence); clearTimeout(timer); clearInterval(watchdog); watchdog = undefined; };
  const teardown = () => { abandon?.(); abandon = undefined; clearTimers(); clearTimeout(changing); changeSound = undefined; heard = null; clearInterval(hold); paused = false; rewind = 0; heldUrl = undefined; hls?.destroy(); hls = null; words?.remove(); words = undefined; video?.remove(); video = null; };

  const self: Tuner & { lastMessage: string | null } = {
    lastMessage: null,
    shift,
    sound,
    subtitles,
    tune(channelId) {
      const mine = ++generation;
      teardown();
      self.lastMessage = null;
      // tuning -> playing <-> recovering; "done" once failed. One `playing` and at most one `failed` per tune.
      let state: "tuning" | "playing" | "recovering" | "done" = "tuning";
      let traceId: string | undefined;
      let recoverStartup=false;
      let expectPicture = false, radio = false;
      let repairAt: number | undefined;
      const restored = (evidence: "frame" | "audio" | "clock") => {
        if (repairAt === undefined) return;
        const elapsedMs = Math.round(performance.now() - repairAt);
        repairAt = undefined;
        if (!document.hidden && elapsedMs >= 0 && elapsedMs <= APPLIANCE_TIMEOUT_MS)
          emit({type:"recovered", source:channelId, elapsedMs, evidence});
      };
      let refreshedStartup=false;
      const cancelReceipt=()=>{
        if(state==="tuning" && traceId && !opts.fetchTicket) {
          report({event:"cancelled",channelId,source:"primary",traceId});
          traceId=undefined;
        }
      };
      let frame: number | undefined;
      let attachment = 0;
      // Sample presentation at most once per second. Some TVs advance the
      // audio clock and decoder counters even when presentation has stopped.
      let probe: number | undefined;
      const clearFrame = () => {
        attachment++;
        if (frame !== undefined) v.cancelVideoFrameCallback?.(frame);
        if (probe !== undefined) v.cancelVideoFrameCallback?.(probe);
        frame = probe = undefined;
      };
      abandon=() => { clearFrame(); cancelReceipt(); };
      let failReason: "tune_failed" | "no_signal" = "no_signal";
      const alive = () => mine === generation && state !== "done";
      const failNow = () => {
        if (!alive()) return;
        const reason = state === "tuning" && failReason === "tune_failed" ? "tune_failed" : "no_signal";
        state = "done";
        clearFrame();
        clearTimers();
        emit({ type: "failed", reason, traceId, source: channelId });
      };
      let deadline = TUNE_TIMEOUT_MS;
      timer = setTimeout(failNow, deadline);

      const v = (video = document.createElement("video"));
      v.className = "iptv-video";
      v.autoplay = true;
      v.controls = !!opts.controls;
      let stale = false; // recovering: `playing` from the stream being replaced must not clear the deadline
      let wasPaused = false; // the guest paused before the recovery: reload without playing
      let started = false;
      const confirm = () => {
        if (!alive() || stale || !started || frame !== undefined) return;
        clearTimeout(timer);
        clearTimeout(silence);
        if (state === "playing" && watchdog !== undefined) return;
        const initial = state === "tuning";
        state = "playing";
        clearInterval(watchdog);
        const sample = mediaProgress(v, () => !!opts.controls || paused);
        let healthy = 0;
        let missing = 0;
        // Measure from automatic reload to fresh presentation, never a
        // playlist response, a language change, or the old decoder's callback.
        const decoded = () => (v as HTMLVideoElement & { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount;
        const baseline = decoded();
        const current = attachment;
        const requestPicture = () => {
          if (!expectPicture || typeof v.requestVideoFrameCallback !== "function" || probe !== undefined) return;
          const id = v.requestVideoFrameCallback(() => {
            if (current !== attachment || probe !== id) return;
            probe = undefined;
            if (!v.paused && !v.seeking) restored("frame");
          });
          probe = id;
        };
        requestPicture();
        watchdog = setInterval(() => {
          const progress = sample();
          if (progress === "idle") repairAt = undefined;
          if (radio && repairAt !== undefined && progress === "moving" && !v.paused) {
            const bytes = decoded();
            if (bytes === undefined || baseline === undefined) restored("clock");
            else if (bytes > baseline) restored("audio");
          }
          missing = progress !== "idle" && probe !== undefined ? missing + 1 : 0;
          // Confirm silence with a second request. One lost callback should
          // not interrupt a working TV. Allow normal buffering on a stopped clock.
          if (missing === 2 && probe !== undefined) {
            v.cancelVideoFrameCallback?.(probe);
            probe = undefined;
          }
          if (progress === "stalled" || missing >= 10 || (missing >= 5 && progress === "moving")) return void fail();
          if (progress !== "idle") requestPicture();
          if (progress === "moving" && !missing) {
            if (++healthy >= HEALTHY_TICKS) refreshed = false;
          } else healthy = 0;
        }, 1000);
        if (initial) emit({ type: "playing", traceId, source: channelId, ...(refreshedStartup && traceId ? {retried:true as const} : {}) });
        traceId = undefined;
      };
      v.addEventListener("playing", () => {
        if (!alive() || stale) return;
        started = true;
        confirm();
      });
      (opts.mount ?? document.body).appendChild(v);
      const text = (words = new SubtitleLayer(v));

      let refreshed = false; // the one-shot ticket refresh; given back after HEALTHY_TICKS of playing
      let bufferedSegment: string | undefined;
      const playlistReady = async (url: string, needed = alive): Promise<"ok" | "forbidden" | "gone"> => {
        while (needed()) {
          let wait = 1000;
          try {
            const res = await fetch(url);
            if (res.status === 200) {
              // The server keeps the previous playlist during failover. Reattaching
              // to its stale tail would replay the last few seconds of the show.
              if (!bufferedSegment || !stale || wasPaused) return "ok";
              const segments = (await res.text()).match(/^seg\d+\.ts(?=\r?$)/gm);
              if (segments?.length && segments[segments.length - 1] !== bufferedSegment) return "ok";
              // Poll just the stale tail sooner during the short recovery.
              wait = 350 + Math.random() * 150;
            } else {
              if (res.status === 403) return "forbidden";
              if (res.status !== 503) return "gone";
              const secs = Number(res.headers.get("Retry-After"));
              if (secs > 0) wait = secs * 1000;
            }
          } catch { /* network blip: retry until the tune or recovery timer ends it */ }
          await new Promise((r) => setTimeout(r, wait));
        }
        return "gone";
      };
      // During a cold takeover the previous ticket is gone and even the
      // ticket service can be unreachable. Retry only a previously playing
      // channel. Never reuse a ticket or retry refused access.
      let retries = 0;
      const load = async (): Promise<void> => {
        // If the original decoder starts during the speculative fetch, leave it alone.
        const refreshing = state === "tuning" && refreshed;
        const stillNeeded = () => alive() && (!refreshing || state === "tuning");
        let url: string, offered: Sound[] = [];
        try {
          const ticket = await (opts.fetchTicket?.(channelId) ?? watchTicket(channelId,state === "tuning" && !traceId,!!opts.roomTv));
          // Picture checks also protect sites without experience telemetry.
          // Older renewal responses may omit the channel kind.
          if (typeof ticket !== "string" && ticket.kind) {
            expectPicture = ticket.kind === "TV";
            radio = ticket.kind === "RADIO";
          }
          if (typeof ticket !== "string" && ticket.traceId) {
            traceId ??= ticket.traceId;
            recoverStartup=ticket.recovery===true;
            if(mine!==generation) {cancelReceipt(); return;}
          }
          url = typeof ticket === "string" ? ticket : ticket.url;
          if (!stillNeeded()) return;
          rewind = (typeof ticket !== "string" && ticket.rewind) || 0;
          heard = typeof ticket !== "string" && ticket.sounds?.length && ticket.sound ? { list: ticket.sounds, now: ticket.sound } : null;
          offered = (typeof ticket !== "string" && ticket.subtitles) || [];
          heldUrl = url;
          const budget = typeof ticket === "string" ? TUNE_TIMEOUT_MS
            : ticket.hasFallback ? FALLBACK_TIMEOUT_MS : ticket.converted ? CONVERTED_TIMEOUT_MS : TUNE_TIMEOUT_MS;
          if (retries) {
            clearReconnect();
            retries = 0;
            clearTimeout(timer);
            timer = setTimeout(failNow, budget);
          } else if (budget > deadline) {
            clearTimeout(timer);
            timer = setTimeout(failNow, budget);
          }
          deadline = budget;
        }
        catch (err) {
          if (!stillNeeded()) return;
          const status = (err as { status?: number }).status;
          if (state === "recovering" && (status === undefined || status === 502 || status === 503 || status === 504)) {
            if (!retries) {
              clearTimeout(timer);
              timer = setTimeout(failNow, APPLIANCE_TIMEOUT_MS);
              notice = document.createElement("div");
              notice.className = "iptv-reconnecting";
              notice.setAttribute("role", "status");
              notice.textContent = t("Reconnecting to live TV…");
              (opts.mount ?? document.body).appendChild(notice);
            }
            const delay = Math.min(15000, 1000 * 2 ** Math.min(retries++, 4));
            retry = setTimeout(() => { if (alive()) void load(); }, delay + Math.random() * 750);
            return;
          }
          // 503 busy/unavailable, or 403 on a phone without the right Wi-Fi sign-in: the backend's words for the guest.
          self.lastMessage = status === 503 || status === 403 ? (err as Error).message : null;
          failReason = "tune_failed";
          return failNow();
        }
        if (!alive()) return;
        // The channel may still be starting: players give up on the first 503, so wait for the playlist here.
        const ready = await playlistReady(url, stillNeeded);
        if (!stillNeeded()) return;
        if (ready === "forbidden" && !refreshed) { refreshed = true; return load(); }
        if (ready !== "ok") return failNow();
        refreshedStartup = refreshing;
        hls?.destroy(); hls = null;
        bufferedSegment = undefined;
        stale = false;
        started = false;
        clearFrame();
        // A player can start its audio clock before it presents a picture.
        // Radio, native tuners and older browsers keep their normal start event.
        if (expectPicture && !wasPaused && typeof v.requestVideoFrameCallback === "function") {
          const current = attachment;
          frame = v.requestVideoFrameCallback(() => {
            if (!alive() || current !== attachment) return;
            frame = undefined;
            confirm();
          });
        }
        // A playlist can load while the decoder stays silent. Spend the
        // single refresh only after attachment, inside the original deadline.
        const play = () => {
          if (state==="tuning" && recoverStartup && !refreshed && !opts.controls) {
            silence=setTimeout(()=>{
              if(alive() && state==="tuning" && !refreshed && (v.readyState<2 || frame !== undefined) && !document.hidden)
                void fail();
            },5000);
          }
          if (!wasPaused) void v.play?.()?.catch(() => {}); };
        if (wasPaused) { // nothing will play until the guest resumes: the recovery is done
          v.autoplay = false;
          clearTimeout(timer);
          state = "playing";
        }
        // Some Chromium builds advertise "maybe" and emit playing, then reject MPEG-TS
        // before decoding a frame. Prefer the HLS demuxer when MediaSource is available.
        const native = v.canPlayType("application/vnd.apple.mpegurl");
        const preferMse = native !== "probably" && typeof MediaSource !== "undefined";
        const Hls = preferMse || !native
          ? await import("hls.js").then(m => m.default).catch(() => null)
          : null;
        if (!alive()) return;
        if (!Hls?.isSupported()) {
          if (!native) return failNow();
          text.offer([]); // a player inside the TV doesn't say which piece is on screen
          v.src = url;
          play();
        } else {
          const h = new Hls({ manifestLoadingMaxRetry: 10, manifestLoadingRetryDelay: 1000, manifestLoadingMaxRetryTimeout: 1000, levelLoadingMaxRetry: 10, levelLoadingRetryDelay: 1000, levelLoadingMaxRetryTimeout: 1000 });
          hls = h;
          h.on(Hls.Events.ERROR, (_e, data) => { if (data.fatal && hls === h) void fail(); });
          h.on(Hls.Events.FRAG_BUFFERED, (_e, { frag }) => {
            if (hls !== h || stale || frag.type !== "main") return;
            bufferedSegment = frag.relurl;
            text.piece(frag.url, frag.start);
          });
          text.offer(offered);
          h.loadSource(url);
          h.attachMedia(v);
          play();
        }
      };
      // An expired or forgotten ticket (backend restart) looks like a playback error or a stall: fetch a new one once,
      // then give up. While playing, the picture holds its last frame until the new ticket's playlist is ready.
      const fail = async () => {
        if (state === "recovering") return; // late errors from the dead stream: the recovery deadline decides
        if (!alive() || refreshed) return failNow();
        refreshed = true;
        clearTimeout(silence);
        if (state === "playing") {
          freeze();
          if (!wasPaused && !document.hidden) repairAt = performance.now();
        }
        return load();
      };
      /** Keeps the last picture on screen until the next ticket plays. */
      const freeze = () => {
        state = "recovering";
        clearFrame();
        stale = true;
        hls?.stopLoad();
        wasPaused = (!!opts.controls || paused) && v.paused && !v.ended; // only a guest pauses; otherwise a TV must always resume
        clearTimers();
        timer = setTimeout(failNow, deadline);
      };
      changeSound = () => {
        if (state === "recovering") changing = setTimeout(() => changeSound?.(), 600);
        if (state !== "playing") return;
        const behind = shift.read()?.behind;
        // A guest who went back stays at the same moment.
        if (behind) v.addEventListener("canplay", function back() {
          if (stale) return;
          v.removeEventListener("canplay", back);
          const r = range();
          if (r) v.currentTime = Math.max(r.start, r.end - behind);
        });
        repairAt = undefined;
        freeze();
        bufferedSegment = undefined; // the same seconds again, in the other language
        void load();
      };
      v.addEventListener("ended", () => void fail());
      v.addEventListener("error", () => void fail());
      void load();
    },
    stop() {
      generation++;
      teardown();
    },
    subscribe(cb) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
  };
  return self;
}

let shared: ReturnType<typeof createHlsTuner> | undefined;
export const getHlsTuner = () => (shared ??= createHlsTuner({roomTv:true}));
