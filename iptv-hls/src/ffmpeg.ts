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

export function ffmpegArgs(o: { source: string; ifaceAddress: string; kind: "TV" | "RADIO"; audioIsAac: boolean; outDir: string; testInput?: boolean; startNumber?: number }): string[] {
  const p = parseSource(o.source);
  if (!p) throw new Error(`invalid source: ${o.source}`);
  const aac = ["-c:a", "aac", "-b:a", "128k", "-ac", "2"];
  const input = o.testInput
    // Dev has no multicast. Two lavfi inputs, so audio is input 1 and both need -re.
    ? ["-re", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25", "-re", "-f", "lavfi", "-i", "sine=frequency=440", "-map", "0:v:0?", "-map", "1:a:0?"]
    // fifo_size counts 188-byte packets and the ring is touched end to end within minutes: 50000 = ~9 MB per channel.
    : ["-i", `${p.rtp ? "rtp" : "udp"}://@${p.group}:${p.port}?localaddr=${o.ifaceAddress}&fifo_size=50000&overrun_nonfatal=1&timeout=10000000`, "-map", "0:v:0?", "-map", "0:a:0?"];
  const video = o.kind === "RADIO" ? ["-vn"] : o.testInput ? ["-c:v", "libx264", "-preset", "veryfast", "-g", "50"] : ["-c:v", "copy"];
  const audio = o.audioIsAac && !o.testInput ? ["-c:a", "copy"] : aac;
  return ["-hide_banner", "-loglevel", "warning", ...input, ...video, ...audio,
    "-f", "hls", "-hls_time", "4", "-hls_list_size", "6",
    // A mid-stream source switch continues the numbering and marks the join for players.
    ...(o.startNumber === undefined ? ["-hls_flags", "delete_segments+omit_endlist"]
      : ["-start_number", String(o.startNumber), "-hls_flags", "delete_segments+omit_endlist+discont_start"]),
    "-hls_segment_filename", `${o.outDir}/seg%d.ts`, `${o.outDir}/index.m3u8`];
}
