import { t } from "../i18n";
import { useEffect, useState } from "react";
import type { Sound, SoundChoice } from "../tuner/types";

const KEY = "live.sound";
// Until the browser closes, so a guest picks their language once and not on every channel.
export const wantedSound = (): string | undefined => { try { return sessionStorage.getItem(KEY) ?? undefined; } catch { return undefined; } };
export const rememberSound = (id: string) => { try { sessionStorage.setItem(KEY, id); } catch { /* this channel only */ } };

/** The languages (or subtitles) of the channel on screen, and choosing one. Null where there is nothing to choose. */
export function useChoice(choice: SoundChoice | undefined, playing: boolean): [{ list: Sound[]; now: string } | null, (id: string) => void] {
  const [sound, set] = useState<{ list: Sound[]; now: string } | null>(null);
  useEffect(() => set((playing && choice?.read()) || null), [choice, playing]);
  return [sound, (id) => { choice?.choose(id); set(choice?.read() ?? null); }];
}

/** "English, hard of hearing", in the language of the guest. */
export const subtitleName = (name: string) => { const [language, ...more] = name.split(", "); return [t(language), ...more.map((m) => t(m))].join(", "); };
