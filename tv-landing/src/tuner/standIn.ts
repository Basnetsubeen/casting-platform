import type { Tuner, TunerEvent } from "./types";

const failing = () => (localStorage.getItem("tuner.fail") ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/** For browsers and the console preview: no tuner here, so show a placeholder and fake the outcome. */
export function createStandInTuner(): Tuner {
  const listeners = new Set<(e: TunerEvent) => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let overlay: HTMLDivElement | null = null;
  const hide = () => { overlay?.remove(); overlay = null; };
  return {
    preview:true,
    tune(source) {
      clearTimeout(timer);
      if (!overlay) {
        overlay = document.createElement("div");
        overlay.className = "iptv-standin";
        overlay.textContent = "Live TV plays on the hotel TV";
        document.body.appendChild(overlay);
      }
      const e: TunerEvent = failing().includes(source) ? { type: "failed", reason: "no_signal", source } : { type: "playing", source };
      timer = setTimeout(() => listeners.forEach((cb) => cb(e)), 400);
    },
    stop() {
      clearTimeout(timer);
      hide();
    },
    subscribe(cb) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
  };
}
