// Samsung / Android TV: the appliance repackages multicast into HLS; this plays it in a full-screen <video>.
import { API_BASE } from "../utils/apiBase";
import type { Tuner, TunerEvent } from "./types";

const TUNE_TIMEOUT_MS = 10_000;
const CONVERTED_TIMEOUT_MS = 20_000; // a converted channel needs longer for its first segment
const STALL_TICKS = 10; // seconds of no playback progress before a playing stream counts as dead
const BUDGET_BACK_MS = 60_000; // playing this long after a recovery earns another one

/** POST /api/iptv/watch -> an absolute playlist URL. A 503 carries a message for the guest. */
type Ticket = string | { url: string; converted?: boolean };
async function watchTicket(channelId: string): Promise<Ticket> {
  const res = await fetch(`${API_BASE}/api/iptv/watch`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channelId }) });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw Object.assign(new Error(body?.message ?? `HTTP ${res.status}`), { status: res.status });
  }
  const { url, converted } = (await res.json()) as { url: string; converted?: boolean };
  return { url: API_BASE + url, converted };
}

export function createHlsTuner(opts: { fetchTicket?: (channelId: string) => Promise<Ticket>; mount?: HTMLElement; controls?: boolean } = {}): Tuner & { lastMessage: string | null } {
  const fetchTicket = opts.fetchTicket ?? watchTicket;
  const listeners = new Set<(e: TunerEvent) => void>();
  const emit = (e: TunerEvent) => listeners.forEach((cb) => cb(e));
  let generation = 0; // a late answer for an abandoned tune must not reach the screen
  let timer: ReturnType<typeof setTimeout> | undefined; // tune or recovery deadline
  let budget: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setInterval> | undefined;
  let video: HTMLVideoElement | null = null;
  let hls: { destroy(): void } | null = null;
  const clearTimers = () => { clearTimeout(timer); clearTimeout(budget); clearInterval(watchdog); };
  const teardown = () => { clearTimers(); hls?.destroy(); hls = null; video?.remove(); video = null; };

  const self: Tuner & { lastMessage: string | null } = {
    lastMessage: null,
    tune(channelId) {
      const mine = ++generation;
      teardown();
      self.lastMessage = null;
      // tuning -> playing <-> recovering; "done" once failed. One `playing` and at most one `failed` per tune.
      let state: "tuning" | "playing" | "recovering" | "done" = "tuning";
      let failReason: "tune_failed" | "no_signal" = "no_signal";
      const alive = () => mine === generation && state !== "done";
      const failNow = () => {
        if (!alive()) return;
        const reason = state === "tuning" && failReason === "tune_failed" ? "tune_failed" : "no_signal";
        state = "done";
        clearTimers();
        emit({ type: "failed", reason, source: channelId });
      };
      let converted = false; // from the watch answer; the cold-start deadline starts at 10 s and is stretched once the answer says so
      const deadline = () => (converted ? CONVERTED_TIMEOUT_MS : TUNE_TIMEOUT_MS);
      timer = setTimeout(failNow, deadline());

      const v = (video = document.createElement("video"));
      v.className = "iptv-video";
      v.autoplay = true;
      v.controls = !!opts.controls;
      let stale = false; // recovering: `playing` from the stream being replaced must not clear the deadline
      let wasPaused = false; // the guest paused before the recovery: reload without playing
      v.addEventListener("playing", () => {
        if (!alive() || stale) return;
        clearTimeout(timer);
        if (state === "tuning") emit({ type: "playing", source: channelId });
        state = "playing";
        clearTimeout(budget);
        budget = setTimeout(() => { refreshed = false; }, BUDGET_BACK_MS);
        // A frozen picture fires no error: watch currentTime (a guest's pause on the phone is not a stall).
        clearInterval(watchdog);
        let last = v.currentTime, still = 0;
        watchdog = setInterval(() => {
          if (v.paused || v.currentTime !== last) { last = v.currentTime; still = 0; }
          else if (++still >= STALL_TICKS) void fail();
        }, 1000);
      });
      (opts.mount ?? document.body).appendChild(v);

      let refreshed = false; // the one-shot ticket refresh; given back after BUDGET_BACK_MS of playing
      const playlistReady = async (url: string): Promise<"ok" | "forbidden" | "gone"> => {
        while (alive()) {
          let wait = 1000;
          try {
            const res = await fetch(url);
            if (res.status === 200) return "ok";
            if (res.status === 403) return "forbidden";
            if (res.status !== 503) return "gone";
            const secs = Number(res.headers.get("Retry-After"));
            if (secs > 0) wait = secs * 1000;
          } catch { /* network blip: retry until the tune or recovery timer ends it */ }
          await new Promise((r) => setTimeout(r, wait));
        }
        return "gone";
      };
      const load = async () => {
        let url: string;
        try {
          const ticket = await fetchTicket(channelId);
          url = typeof ticket === "string" ? ticket : ticket.url;
          const was = converted;
          converted = typeof ticket === "string" ? false : !!ticket.converted;
          if (converted && !was && alive() && (state === "tuning" || state === "recovering")) { clearTimeout(timer); timer = setTimeout(failNow, deadline()); }
        }
        catch (err) {
          if (!alive()) return;
          const status = (err as { status?: number }).status;
          // 503 busy/unavailable, or 403 on a phone without the right Wi-Fi sign-in: the backend's words for the guest.
          self.lastMessage = status === 503 || status === 403 ? (err as Error).message : null;
          failReason = "tune_failed";
          return failNow();
        }
        if (!alive()) return;
        // The channel may still be starting: players give up on the first 503, so wait for the playlist here.
        const ready = await playlistReady(url);
        if (!alive()) return;
        if (ready === "forbidden" && !refreshed) { refreshed = true; return load(); }
        if (ready !== "ok") return failNow();
        hls?.destroy(); hls = null;
        stale = false;
        const play = () => { if (!wasPaused) void v.play?.()?.catch(() => {}); };
        if (wasPaused) { // nothing will play until the guest resumes: the recovery is done
          v.autoplay = false;
          clearTimeout(timer);
          state = "playing";
        }
        if (v.canPlayType("application/vnd.apple.mpegurl")) {
          v.src = url;
          play();
        } else {
          const { default: Hls } = await import("hls.js");
          if (!alive()) return;
          // A 503 playlist while the channel starts is retried for ~10 s; the no-progress timer ends it.
          const h = new Hls({ manifestLoadingMaxRetry: 10, manifestLoadingRetryDelay: 1000, manifestLoadingMaxRetryTimeout: 1000, levelLoadingMaxRetry: 10, levelLoadingRetryDelay: 1000, levelLoadingMaxRetryTimeout: 1000 });
          hls = h;
          h.on(Hls.Events.ERROR, (_e, data) => { if (data.fatal) void fail(); });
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
        if (state === "playing") {
          state = "recovering";
          stale = true;
          wasPaused = !!opts.controls && v.paused; // only a phone guest can pause; a TV must always resume
          clearTimers();
          timer = setTimeout(failNow, TUNE_TIMEOUT_MS);
        }
        return load();
      };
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
export const getHlsTuner = () => (shared ??= createHlsTuner());
