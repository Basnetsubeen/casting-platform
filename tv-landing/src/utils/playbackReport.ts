import { API_BASE } from "./apiBase";
import { fetchWithTimeout } from "./fetchWithTimeout";

export function report(body: {
  event: "started" | "source_error" | "fallback" | "unavailable";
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
