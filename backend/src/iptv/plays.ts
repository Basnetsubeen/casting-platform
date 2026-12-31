import type { Line } from "./sound.js";

export type Formats = {
  video: "h264" | "h265" | "mpeg2" | "other" | "none" | null;
  audio: "aac" | "mp2" | "ac3" | "eac3" | "other" | null;
  /** Sound, where there is more than one, and subtitles. */ tracks?: Line[];
};
export type PlaysOn = "all" | "all-converted" | "lg-only-mpeg2" | "lg-only-h265" | "lg-only-mpeg2-off" | "lg-only-h265-off" | "lg-only-unknown" | "unchecked";

/** Video is only ever copied, so TV needs h264; radio needs audio we can name. */
export const sourceQualifies = (kind: "TV" | "RADIO", f: Formats | null) =>
  !!f && (kind === "TV" ? f.video === "h264" : f.audio !== null && f.audio !== "other");

/** Sources iptv-hls can convert to H.264 (TV only; the caller checks the kind). */
export const convertible = (f: Formats | null) => f?.video === "mpeg2" || f?.video === "h265";
export const playsOutsideLg = (p: PlaysOn) => p === "all" || p === "all-converted";

export function playsOn(kind: "TV" | "RADIO", primary: Formats | null, backup: Formats | null, convert: boolean): PlaysOn {
  if (sourceQualifies(kind, primary) || sourceQualifies(kind, backup)) return "all";
  if (kind === "TV" && convert && (convertible(primary) || convertible(backup))) return "all-converted";
  if (!primary && !backup) return "unchecked";
  const video = (primary ?? backup)?.video; // primary first; the backup speaks only when the primary is unknown
  const off = kind === "TV" && !convert ? "-off" : "";
  return video === "mpeg2" ? `lg-only-mpeg2${off}` : video === "h265" ? `lg-only-h265${off}` : "lg-only-unknown";
}
