import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { encoderTestArgs } from "./ffmpeg.js";

export type Encoder = { encoder: "hardware" | "software"; reason?: string };
type Run = (args: string[], timeoutMs: number) => { status: number | null; stderr: string };

const runFfmpeg: Run = (args, timeout) => {
  const r = spawnSync("ffmpeg", args, { timeout, encoding: "utf8" });
  // A timeout kills ffmpeg (signal set) or fails the spawn with ETIMEDOUT: both read as "no answer".
  const timedOut = r.signal !== null || (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  return { status: timedOut ? null : r.error ? 1 : r.status, stderr: r.stderr ?? "" };
};

// Runs once at service start: a one-frame h264_vaapi encode decides hardware or software for the whole service.
export function detectEncoder(run: Run = runFfmpeg, exists: (p: string) => boolean = existsSync): Encoder {
  if (!exists("/dev/dri/renderD128")) return { encoder: "software", reason: "No video hardware found." };
  const r = run(encoderTestArgs(), 5000);
  if (r.status === null) return { encoder: "software", reason: "The video hardware didn't answer in time." };
  if (r.status !== 0) return { encoder: "software", reason: "The video hardware can't encode H.264." };
  return { encoder: "hardware" };
}
