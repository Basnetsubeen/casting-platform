import { t } from "../i18n";
import { useEffect, useState } from "react";
import type { Shift, Tuner } from "../tuner/types";

/** Reads where the picture is, once a second while a channel plays. Null when this channel can't be paused. */
export function useShift(tuner: Tuner | undefined, playing: boolean): [Shift | null, () => void] {
  const [shift, set] = useState<Shift | null>(null);
  const read = () => set((old) => {
    const now = tuner?.shift?.read() ?? null;
    return old && now && old.paused === now.paused && old.behind === now.behind && old.back === now.back ? old : now;
  });
  useEffect(() => {
    if (!playing || !tuner?.shift) return set(null);
    read();
    const timer = setInterval(read, 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tuner, playing]);
  return [shift, read];
}

export const behindText = (s: Shift) => {
  const at = Math.floor(s.behind / 60) + ":" + String(s.behind % 60).padStart(2, "0");
  return (s.paused ? t("Paused") : s.behind ? "" : t("Live")) + (s.behind ? (s.paused ? ", " : "") + t("{time} behind live", { time: at }) : "");
};
