import { useEffect, useState } from "react";
import type { Sound, Tuner } from "../tuner/types";

const KEY = "live.sound";
// Until the browser closes, so a guest picks their language once and not on every channel.
export const wantedSound = (): string | undefined => { try { return sessionStorage.getItem(KEY) ?? undefined; } catch { return undefined; } };
export const rememberSound = (id: string) => { try { sessionStorage.setItem(KEY, id); } catch { /* this channel only */ } };

/** The languages of the channel on screen, and choosing one. Null where there is nothing to choose. */
export function useSound(tuner: Tuner | undefined, playing: boolean): [{ list: Sound[]; now: string } | null, (id: string) => void] {
  const [sound, set] = useState<{ list: Sound[]; now: string } | null>(null);
  useEffect(() => set((playing && tuner?.sound?.read()) || null), [tuner, playing]);
  return [sound, (id) => { tuner?.sound?.choose(id); set(tuner?.sound?.read() ?? null); }];
}
