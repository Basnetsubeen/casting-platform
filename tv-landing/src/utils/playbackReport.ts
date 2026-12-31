import { API_BASE } from "./apiBase";
import { fetchWithTimeout } from "./fetchWithTimeout";

/** How often a player says it is still on the same channel. The hotel counts minutes per channel, never per room. */
export const WATCHING_MS = 5 * 60_000;

export function report(body: {
  retried?: true;
  evidence?: "frame" | "audio" | "clock";
  elapsedMs?: number;
  event: "recovered" | "cancelled" | "started" | "source_error" | "fallback" | "unavailable" | "watching";
  channelId: string;
  traceId?: string;
  source: "primary" | "backup";
  reason?: "tune_failed" | "no_signal";
}) {
  // Diagnostics only: a lost report must never disturb the picture.
  void fetchWithTimeout(
    `${API_BASE}/api/iptv/playback`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    5_000,
  ).catch(() => {});
}
