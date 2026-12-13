export type Formats = {
  video: "h264" | "h265" | "mpeg2" | "other" | "none" | null;
  audio: "aac" | "mp2" | "ac3" | "eac3" | "other" | null;
};
export type PlaysOn = "all" | "lg-only-mpeg2" | "lg-only-h265" | "lg-only-unknown" | "unchecked";

/** Video is only ever copied, so TV needs h264; radio needs audio we can name. */
export const sourceQualifies = (kind: "TV" | "RADIO", f: Formats | null) =>
  !!f && (kind === "TV" ? f.video === "h264" : f.audio !== null && f.audio !== "other");

export function playsOn(kind: "TV" | "RADIO", primary: Formats | null, backup: Formats | null): PlaysOn {
  if (sourceQualifies(kind, primary) || sourceQualifies(kind, backup)) return "all";
  if (!primary && !backup) return "unchecked";
  return primary?.video === "mpeg2" ? "lg-only-mpeg2" : primary?.video === "h265" ? "lg-only-h265" : "lg-only-unknown";
}
