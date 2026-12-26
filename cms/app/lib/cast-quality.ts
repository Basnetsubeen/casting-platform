export type Reason = "cuts" | "wifi-weak" | "wifi-fair" | "slow" | "test-failed" | "test-stalled" | "test-slow";
export type CastTest = { at: number; ok: boolean; step: string | null; openMs: number | null; playMs: number | null; stalls: number; message: string };
export type RoomQuality = { id: string; name: string; room: string | null; live: boolean; checkoutPending?: boolean; checkoutOverdue?: boolean; casting: boolean; score: number | null; reasons: Reason[]; hours: number; cuts: number; replyMs: number | null; wifi: number | null; test: CastTest | null; days: { day: string; hours: number; cuts: number }[] };

/** What is wrong, and what to do about it. */
export const REASON: Record<Reason, [what: string, fix: string]> = {
  "test-failed": ["The last test failed", "Restart the Chromecast, then test again. If the player doesn’t open, check that it has internet."],
  cuts: ["Drops while guests cast", "The Chromecast keeps losing the network. Look at its Wi-Fi signal and channel, or give it a cable adapter."],
  "wifi-weak": ["Weak Wi-Fi", "Too weak for steady video. Move the Chromecast out from behind the TV, or the access point closer."],
  "wifi-fair": ["Wi-Fi is only fair", "Works, with little to spare when the hotel is busy."],
  slow: ["Slow to answer", "Often a busy Wi-Fi channel. Compare rooms on the same access point."],
  "test-stalled": ["Paused to load in the last test", "Video reaches it too slowly. Check Wi-Fi first."],
  "test-slow": ["Slow to start in the last test", "Restart it. If it stays slow, it may be an older model."],
};
export const grade = (score: number | null): ["" | "status-online" | "status-degraded" | "status-offline", string] => score === null ? ["", "Not known yet"] : score >= 85 ? ["status-online", "Good"] : score >= 60 ? ["status-degraded", "Fair"] : ["status-offline", "Poor"];
/** Worst first, and rooms nothing is known about last. */
export const worstFirst = (a: RoomQuality, b: RoomQuality) => (a.score ?? 101) - (b.score ?? 101) || (a.room ?? a.name).localeCompare(b.room ?? b.name, undefined, { numeric: true });
