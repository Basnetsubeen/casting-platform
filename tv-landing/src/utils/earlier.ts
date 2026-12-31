import { tag } from "../i18n";
import type { Sound } from "../tuner/types";
import type { IptvProgramme } from "../types/tvHome";
import { API_BASE } from "./apiBase";
import { fetchWithTimeout } from "./fetchWithTimeout";
import { unlockHeader } from "./liveUnlock";
import { wantedSound } from "./sound";

/** Programmes on one channel that can be watched from the start, newest first. Empty where the hotel doesn't keep any. */
export async function earlierOn(channelId: string, scope = ""): Promise<IptvProgramme[]> {
  try {
    const res = await fetchWithTimeout(`${API_BASE}/api/iptv/hls/earlier?channel=${encodeURIComponent(channelId)}${scope.replace("?", "&")}`, { headers: unlockHeader() }, 8000);
    const rows: unknown = res.ok ? await res.json() : [];
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
}

/** A playlist for one programme. The error carries words for the guest. */
export async function openEarlier(channelId: string, starts: string): Promise<{ url: string; subtitles?: Sound[] }> {
  const res = await fetchWithTimeout(`${API_BASE}/api/iptv/watch`, { method: "POST", headers: { "Content-Type": "application/json", ...unlockHeader() }, body: JSON.stringify({ channelId, starts, sound: wantedSound() }) }, 8500);
  const body = (await res.json().catch(() => null)) as { url?: string; message?: string; subtitles?: Sound[] } | null;
  if (!res.ok || !body?.url) throw new Error((res.status < 500 && body?.message) || "This programme can’t be played right now.");
  return { url: API_BASE + body.url, subtitles: body.subtitles };
}

const clock = (d: Date) => String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
/** 20:30 today, or Thu 20:30. */
export function whenShown(startsAt: string, now: number): string {
  const d = new Date(startsAt);
  return d.toDateString() === new Date(now).toDateString() ? clock(d) : d.toLocaleDateString(tag() ?? "en-AU", { weekday: "short" }) + " " + clock(d);
}
