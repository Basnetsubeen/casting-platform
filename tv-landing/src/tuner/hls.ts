// Samsung / Android TV: the appliance repackages multicast into HLS; this plays it in a full-screen <video>.
import { API_BASE } from "../utils/apiBase";
import type { Tuner, TunerEvent } from "./types";

const TUNE_TIMEOUT_MS = 10_000;

/** POST /api/iptv/watch -> an absolute playlist URL. A 503 carries a message for the guest. */
async function watchTicket(channelId: string): Promise<string> {
  const res = await fetch(`${API_BASE}/api/iptv/watch`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channelId }) });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw Object.assign(new Error(body?.message ?? `HTTP ${res.status}`), { status: res.status });
  }
  return API_BASE + ((await res.json()) as { url: string }).url;
}

export function createHlsTuner(opts: { fetchTicket?: (channelId: string) => Promise<string>; mount?: HTMLElement; controls?: boolean } = {}): Tuner & { lastMessage: string | null } {
  const fetchTicket = opts.fetchTicket ?? watchTicket;
  const listeners = new Set<(e: TunerEvent) => void>();
  const emit = (e: TunerEvent) => listeners.forEach((cb) => cb(e));
  let generation = 0; // a late answer for an abandoned tune must not reach the screen
  let timer: ReturnType<typeof setTimeout> | undefined;
  let video: HTMLVideoElement | null = null;
  let hls: { destroy(): void } | null = null;
  const teardown = () => { hls?.destroy(); hls = null; video?.remove(); video = null; };

  const self: Tuner & { lastMessage: string | null } = {
    lastMessage: null,
    tune(channelId) {
      const mine = ++generation;
      clearTimeout(timer);
      teardown();
      self.lastMessage = null;
      let settled = false; // one answer per tune
      const settle = (e: TunerEvent) => { if (settled || mine !== generation) return; settled = true; clearTimeout(timer); emit(e); };
      timer = setTimeout(() => settle({ type: "failed", reason: "no_signal", source: channelId }), TUNE_TIMEOUT_MS);

      const v = (video = document.createElement("video"));
      v.className = "iptv-video";
      v.autoplay = true;
      v.controls = !!opts.controls;
      v.addEventListener("playing", () => settle({ type: "playing", source: channelId }));
      (opts.mount ?? document.body).appendChild(v);

      let refreshed = false;
      const playlistReady = async (url: string): Promise<"ok" | "forbidden" | "gone"> => {
        while (mine === generation && !settled) {
          let wait = 1000;
          try {
            const res = await fetch(url);
            if (res.status === 200) return "ok";
            if (res.status === 403) return "forbidden";
            if (res.status !== 503) return "gone";
            const secs = Number(res.headers.get("Retry-After"));
            if (secs > 0) wait = secs * 1000;
          } catch { /* network blip: retry until the tune timer ends it */ }
          await new Promise((r) => setTimeout(r, wait));
        }
        return "gone";
      };
      const load = async () => {
        let url: string;
        try { url = await fetchTicket(channelId); }
        catch (err) {
          if (mine !== generation) return;
          self.lastMessage = (err as { status?: number }).status === 503 ? (err as Error).message : null;
          return settle({ type: "failed", reason: "tune_failed", source: channelId });
        }
        if (mine !== generation) return;
        // The channel may still be starting: players give up on the first 503, so wait for the playlist here.
        const ready = await playlistReady(url);
        if (mine !== generation || settled) return;
        if (ready === "forbidden" && !refreshed) { refreshed = true; return load(); }
        if (ready !== "ok") return settle({ type: "failed", reason: "no_signal", source: channelId });
        hls?.destroy(); hls = null;
        if (v.canPlayType("application/vnd.apple.mpegurl")) {
          v.src = url;
          void v.play?.()?.catch(() => {});
        } else {
          const { default: Hls } = await import("hls.js");
          if (mine !== generation) return;
          // A 503 playlist while the channel starts is retried for ~10 s; the no-progress timer ends it.
          const h = new Hls({ manifestLoadingMaxRetry: 10, manifestLoadingRetryDelay: 1000, manifestLoadingMaxRetryTimeout: 1000, levelLoadingMaxRetry: 10, levelLoadingRetryDelay: 1000, levelLoadingMaxRetryTimeout: 1000 });
          hls = h;
          h.on(Hls.Events.ERROR, (_e, data) => { if (data.fatal) void fail(); });
          h.loadSource(url);
          h.attachMedia(v);
          void v.play?.()?.catch(() => {});
        }
      };
      // An expired ticket looks like a playback error: fetch a new one once, then give up.
      const fail = async () => {
        if (settled || mine !== generation) return;
        if (!refreshed) { refreshed = true; return load(); }
        settle({ type: "failed", reason: "no_signal", source: channelId });
      };
      v.addEventListener("error", () => void fail());
      void load();
    },
    stop() {
      generation++;
      clearTimeout(timer);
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
