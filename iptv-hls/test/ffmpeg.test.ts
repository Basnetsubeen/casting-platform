import { describe, expect, it } from "vitest";
import { ffmpegArgs } from "../src/ffmpeg.js";

const base = ["-hide_banner", "-loglevel", "warning"];
const hls = ["-f", "hls", "-hls_time", "4", "-hls_list_size", "6", "-hls_flags", "delete_segments+omit_endlist",
  "-hls_segment_filename", "/out/c1/seg%d.ts", "/out/c1/index.m3u8"];
const udpIn = ["-i", "udp://@239.1.1.5:1234?localaddr=10.0.0.2&fifo_size=1000000&overrun_nonfatal=1&timeout=10000000"];
const maps = ["-map", "0:v:0?", "-map", "0:a:0?"];
const o = { source: "udp://239.1.1.5:1234", ifaceAddress: "10.0.0.2", outDir: "/out/c1" };

describe("ffmpegArgs", () => {
  it("TV with AAC copies both", () => {
    expect(ffmpegArgs({ ...o, kind: "TV", audioIsAac: true }))
      .toEqual([...base, ...udpIn, ...maps, "-c:v", "copy", "-c:a", "copy", ...hls]);
  });
  it("TV with mp2 transcodes audio to AAC", () => {
    expect(ffmpegArgs({ ...o, kind: "TV", audioIsAac: false }))
      .toEqual([...base, ...udpIn, ...maps, "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-ac", "2", ...hls]);
  });
  it("radio drops video", () => {
    expect(ffmpegArgs({ ...o, kind: "RADIO", audioIsAac: false }))
      .toEqual([...base, ...udpIn, ...maps, "-vn", "-c:a", "aac", "-b:a", "128k", "-ac", "2", ...hls]);
  });
  it("RTP sources use rtp://@", () => {
    expect(ffmpegArgs({ ...o, source: "rtp://239.2.0.1:5000", kind: "TV", audioIsAac: true }))
      .toEqual([...base, "-i", "rtp://@239.2.0.1:5000?localaddr=10.0.0.2&fifo_size=1000000&overrun_nonfatal=1&timeout=10000000",
        ...maps, "-c:v", "copy", "-c:a", "copy", ...hls]);
  });
  it("test input uses lavfi and encodes H.264 + AAC", () => {
    expect(ffmpegArgs({ ...o, kind: "TV", audioIsAac: true, testInput: true })).toEqual([...base,
      "-re", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25", "-re", "-f", "lavfi", "-i", "sine=frequency=440",
      "-map", "0:v:0?", "-map", "1:a:0?", "-c:v", "libx264", "-preset", "veryfast", "-g", "50",
      "-c:a", "aac", "-b:a", "128k", "-ac", "2", ...hls]);
  });
  it("a mid-stream switch continues numbering and marks a discontinuity", () => {
    expect(ffmpegArgs({ ...o, kind: "TV", audioIsAac: true, startNumber: 7 }))
      .toEqual([...base, ...udpIn, ...maps, "-c:v", "copy", "-c:a", "copy", "-f", "hls", "-hls_time", "4", "-hls_list_size", "6",
        "-start_number", "7", "-hls_flags", "delete_segments+omit_endlist+discont_start",
        "-hls_segment_filename", "/out/c1/seg%d.ts", "/out/c1/index.m3u8"]);
  });
  it("rejects anything but a multicast udp/rtp source", () => {
    for (const source of ["udp://10.0.0.1:1", "http://x", "udp://239.1.1.5:1234;rm", "udp://239.1.1.5:1234 -y", "udp://239.1.1.5:1234?x=1"])
      expect(() => ffmpegArgs({ ...o, source, kind: "TV", audioIsAac: true })).toThrow();
  });
});
