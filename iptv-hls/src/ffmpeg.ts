// timeout=10000000 (µs): ffmpeg exits after 10 s without input, so a silent multicast fails over instead of freezing.
// Same strict check as iptv-probe's parseSource (separate package, so copied): multicast IPv4 group and port only.
const SOURCE = /^(udp|rtp):\/\/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/;

export function parseSource(s: string): { group: string; port: number; rtp: boolean } | null {
  const m = SOURCE.exec(s);
  if (!m) return null;
  const o = m.slice(2, 6).map(Number);
  const port = Number(m[6]);
  if (o.some((n) => n > 255) || o[0] < 224 || o[0] > 239 || port < 1 || port > 65535) return null;
  return { group: o.join("."), port, rtp: m[1] === "rtp" };
}

// ffmpeg stderr that means the VAAPI device/encoder is at fault, not the source.
export const HW_FAULT = /vaapi|hwupload|hw_?device|renderD|Failed to (initiali[sz]e|create).*(device|encoder|filter)/i;

const VAAPI_DEVICE = "/dev/dri/renderD128";
const KEYFRAMES = ["-force_key_frames", "expr:gte(t,n_forced*2)"];
const SCALE = "scale=-2:'min(ih,1080)'";

// One-frame VAAPI H.264 encode: proves the device and encoder work before the runner relies on them.
export function encoderTestArgs(): string[] {
  return ["-hide_banner", "-loglevel", "error", "-init_hw_device", `vaapi=va:${VAAPI_DEVICE}`, "-filter_hw_device", "va",
    "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25", "-frames:v", "1",
    "-vf", "format=nv12,hwupload", "-c:v", "h264_vaapi", "-f", "null", "-"];
}

export function ffmpegArgs(o: { source: string; from?: string[]; ifaceAddress: string; kind: "TV" | "RADIO"; audioIsAac: boolean; /** Every sound track to keep, first one first. Empty means only the first. */ sounds?: number[]; /** Subtitle streams to hand over beside the picture. */ subtitles?: number[]; outDir: string; testInput?: boolean; standby?: boolean; startNumber?: number; video?: "copy" | "convert"; encoder?: "hardware" | "software" }): string[] {
  const p = parseSource(o.source);
  if (!p) throw new Error(`invalid source: ${o.source}`);
  const sounds = o.kind === "TV" && !o.testInput && (o.sounds?.length ?? 0) > 1 ? o.sounds! : [];
  const aac = ["-c:a", "aac", "-b:a", "128k", "-ac", "2"];
  const input = o.testInput
    // Dev has no multicast. Two lavfi inputs, so audio is input 1 and both need -re.
    ? ["-re", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25", "-re", "-f", "lavfi", "-i", "sine=frequency=440", "-map", "0:v:0?", "-map", "1:a:0?"]
    // fifo_size counts 188-byte packets and the ring is touched end to end within minutes: 50000 = ~9 MB per channel.
    : ["-i", `${p.rtp ? "rtp" : "udp"}://@${p.group}:${p.port}?localaddr=${o.ifaceAddress}&fifo_size=50000&overrun_nonfatal=1&timeout=10000000${o.from?.length ? "&sources=" + o.from.join(",") : ""}`, "-map", "0:v:0?", ...(sounds.length ? sounds.flatMap((pid) => ["-map", `0:i:0x${pid.toString(16)}?`]) : ["-map", "0:a:0?"])];
  // On the clock of the picture. A stream the broadcaster dropped is left out, and the sound keeps this output from being
  // empty then, because FFmpeg would stop the picture over it. Subtitles don't wait for each other.
  const words = o.kind === "TV" && !o.testInput && o.subtitles?.length
    ? ["-map", "0:a:0?", ...o.subtitles.flatMap((pid) => ["-map", `0:i:${pid}?`]), "-c", "copy", "-max_interleave_delta", "100000", "-flush_packets", "1", "-f", "mpegts", "pipe:1"] : [];
  const convert = o.kind === "TV" && o.video === "convert";
  const hw = convert && o.encoder === "hardware";
  // h264_vaapi takes the level as the integer 41; libx264 takes 4.1.
  const video = o.kind === "RADIO" ? ["-vn"]
    : hw ? ["-vf", `format=nv12,hwupload,deinterlace_vaapi=auto=1,scale_vaapi=w=-2:h='min(ih,1080)':format=nv12`,
      "-c:v", "h264_vaapi", "-profile:v", "high", "-level", "41", "-rc_mode", "VBR", "-b:v", "5M", "-maxrate", "7500k", "-bufsize", "10M", ...KEYFRAMES]
    : convert ? ["-vf", `bwdif=mode=send_frame:deint=interlaced,${SCALE},format=yuv420p`,
      "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-profile:v", "high", "-level", "4.1", "-crf", "21", "-maxrate", "7500k", "-bufsize", "10M", "-sc_threshold", "0", ...KEYFRAMES]
    : o.testInput ? ["-c:v", "libx264", "-preset", "veryfast", "-g", "50"] : ["-c:v", "copy"];
  const hwInit = hw ? ["-init_hw_device", `vaapi=va:${VAAPI_DEVICE}`, "-filter_hw_device", "va"] : [];
  // Without the limit, a language that falls silent holds the picture back for ten seconds.
  const audio = sounds.length ? [...aac, "-max_interleave_delta", "500000"] : o.audioIsAac && !o.testInput ? ["-c:a", "copy"] : aac;
  // Limit cold-start demuxing and shorten the first playlist without shrinking the steady TV window.
  const quickStart = !o.testInput && !o.standby && !convert && o.kind === "TV";
  const shortSegments = o.standby || o.kind === "RADIO";
  return ["-hide_banner", "-loglevel", "warning", ...hwInit, ...((quickStart || shortSegments) && !o.testInput ? ["-analyzeduration", o.standby ? "850000" : "2000000"] : []), ...input, ...video, ...audio,
    ...(quickStart ? ["-hls_init_time", "2"] : []), "-f", "hls", "-hls_time", o.standby ? "1" : shortSegments ? "2" : "4", "-hls_list_size", "6",
    // A mid-stream source switch continues the numbering and marks the join for players.
    ...(o.startNumber === undefined ? ["-hls_flags", "delete_segments+omit_endlist"]
      : ["-start_number", String(o.startNumber), "-hls_flags", "delete_segments+omit_endlist+discont_start"]),
    "-hls_segment_filename", `${o.outDir}/seg%d.ts`, `${o.outDir}/index.m3u8`, ...words];
}
