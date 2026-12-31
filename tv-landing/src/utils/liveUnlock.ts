import { getToken } from "../guest/roomTv";

let stay: string | null = null;
export function bindPlayback(next: string | null) {
  if (stay !== next || !next) setUnlock("");
  stay = next;
  // Navigation between TV pages reloads the app. Keep audio and subtitles only within this stay.
  try {
    if (!next || sessionStorage.getItem("live.stay") !== next) for (const key of ["live.sound", "live.subtitles"]) sessionStorage.removeItem(key);
    if (next) sessionStorage.setItem("live.stay", next);
    else sessionStorage.removeItem("live.stay");
  } catch { /* storage disabled */ }
}
export function playbackHeaders(): Record<string, string> {
  try {
    const tv = getToken();
    if (tv) return { "X-Room-TV": tv, ...(stay && { "X-Room-Stay": stay }) };
  } catch { /* legacy, unenrolled screens */ }
  return {};
}

// Memory only: leaving Live TV or restarting the TV asks for the PIN again.
let token = "";
export const setUnlock = (value: string) => { token = value; };
export const unlockHeader = (): Record<string, string> => ({ ...playbackHeaders(), ...(token && { "X-Live-Unlock": token }) });
