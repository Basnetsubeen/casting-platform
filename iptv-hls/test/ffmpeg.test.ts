import { describe, expect, it } from "vitest";
import { HW_FAULT, encoderTestArgs, ffmpegArgs } from "../src/ffmpeg.js";

const base = ["-hide_banner", "-loglevel", "warning"];
const hls = ["-f", "hls", "-hls_time", "4", "-hls_list_size", "6", "-hls_flags", "delete_segments+omit_endlist",
  "-hls_segment_filename", "/out/c1/seg%d.ts", "/out/c1/index.m3u8"];
const tv = [...base, "-analyzeduration", "2000000"];
const initial = ["-hls_init_time", "2"];
const udpIn = ["-i", "udp://@239.1.1.5:1234?localaddr=10.0.0.2&fifo_size=50000&overrun_nonfatal=1&timeout=10000000"];
const maps = ["-map", "0:v:0?", "-map", "0:a:0?"];
const o = { source: "udp://239.1.1.5:1234", ifaceAddress: "10.0.0.2", outDir: "/out/c1" };

describe("ffmpegArgs", () => {
  it("TV with AAC copies both", () => {
    expect(ffmpegArgs({ ...o, kind: "TV", audioIsAac: true }))
      .toEqual([...tv, ...udpIn, ...maps, "-c:v", "copy", "-c:a", "copy", ...initial, ...hls]);
  });
  it("TV with mp2 transcodes audio to AAC", () => {
    expect(ffmpegArgs({ ...o, kind: "TV", audioIsAac: false }))
      .toEqual([...tv, ...udpIn, ...maps, "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-ac", "2", ...initial, ...hls]);
  });
  it("radio drops video and bounds startup with a short probe and 2 second segments", () => {
    const radioHls = [...hls];
    radioHls[radioHls.indexOf("-hls_time") + 1] = "2";
    expect(ffmpegArgs({ ...o, kind: "RADIO", audioIsAac: false }))
      .toEqual([...base, "-analyzeduration", "2000000", ...udpIn, ...maps, "-vn", "-c:a", "aac", "-b:a", "128k", "-ac", "2", ...radioHls]);
  });
  it("RTP sources use rtp://@", () => {
    expect(ffmpegArgs({ ...o, source: "rtp://239.2.0.1:5000", kind: "TV", audioIsAac: true }))
      .toEqual([...tv, "-i", "rtp://@239.2.0.1:5000?localaddr=10.0.0.2&fifo_size=50000&overrun_nonfatal=1&timeout=10000000",
        ...maps, "-c:v", "copy", "-c:a", "copy", ...initial, ...hls]);
  });
  it("plays only the senders the hotel accepted", () => {
    expect(ffmpegArgs({ ...o, from: ["10.0.5.2", "10.0.5.3"], kind: "TV", audioIsAac: true })).toContain(udpIn[1] + "&sources=10.0.5.2,10.0.5.3");
  });
  it("test input uses lavfi and encodes H.264 + AAC", () => {
    expect(ffmpegArgs({ ...o, kind: "TV", audioIsAac: true, testInput: true })).toEqual([...base,
      "-re", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25", "-re", "-f", "lavfi", "-i", "sine=frequency=440",
      "-map", "0:v:0?", "-map", "1:a:0?", "-c:v", "libx264", "-preset", "veryfast", "-g", "50",
      "-c:a", "aac", "-b:a", "128k", "-ac", "2", ...hls]);
  });
  it("a mid-stream switch continues numbering and marks a discontinuity", () => {
    expect(ffmpegArgs({ ...o, kind: "TV", audioIsAac: true, startNumber: 7 }))
      .toEqual([...tv, ...udpIn, ...maps, "-c:v", "copy", "-c:a", "copy", ...initial, "-f", "hls", "-hls_time", "4", "-hls_list_size", "6",
        "-start_number", "7", "-hls_flags", "delete_segments+omit_endlist+discont_start",
        "-hls_segment_filename", "/out/c1/seg%d.ts", "/out/c1/index.m3u8"]);
  });
  it("rejects anything but a multicast udp/rtp source", () => {
    for (const source of ["udp://10.0.0.1:1", "http://x", "udp://239.1.1.5:1234;rm", "udp://239.1.1.5:1234 -y", "udp://239.1.1.5:1234?x=1"])
      expect(() => ffmpegArgs({ ...o, source, kind: "TV", audioIsAac: true })).toThrow();
  });
  const pair = (a: string[], k: string, v: string) => a[a.indexOf(k) + 1] === v && a.includes(k);
  it("software conversion de-interlaces, scales and encodes H.264 high", () => {
    const a = ffmpegArgs({ ...o, kind: "TV", audioIsAac: true, video: "convert" });
    const vf = a[a.indexOf("-vf") + 1];
    expect(vf).toContain("bwdif=mode=send_frame:deint=interlaced");
    expect(vf).toContain("scale=-2:'min(ih,1080)'");
    expect(vf.endsWith("format=yuv420p")).toBe(true);
    for (const [k, v] of [["-c:v", "libx264"], ["-threads", "2"], ["-preset", "veryfast"], ["-profile:v", "high"], ["-level", "4.1"], ["-crf", "21"],
      ["-maxrate", "7500k"], ["-bufsize", "10M"], ["-sc_threshold", "0"], ["-force_key_frames", "expr:gte(t,n_forced*2)"]]) expect(pair(a, k, v)).toBe(true);
    expect(a[a.indexOf("-c:v") + 1]).not.toBe("copy");
  });
  it("hardware conversion uses VAAPI on renderD128", () => {
    const a = ffmpegArgs({ ...o, kind: "TV", audioIsAac: true, video: "convert", encoder: "hardware" });
    expect(pair(a, "-init_hw_device", "vaapi=va:/dev/dri/renderD128")).toBe(true);
    expect(a.indexOf("-init_hw_device")).toBeLessThan(a.indexOf("-i"));
    expect(pair(a, "-filter_hw_device", "va")).toBe(true);
    const vf = a[a.indexOf("-vf") + 1];
    for (const f of ["hwupload", "deinterlace_vaapi=auto=1", "scale_vaapi"]) expect(vf).toContain(f);
    for (const [k, v] of [["-c:v", "h264_vaapi"], ["-rc_mode", "VBR"], ["-b:v", "5M"], ["-maxrate", "7500k"]]) expect(pair(a, k, v)).toBe(true);
  });
  it("copy stays copy and ignores the encoder", () => {
    expect(ffmpegArgs({ ...o, kind: "TV", audioIsAac: true, video: "copy", encoder: "hardware" }))
      .toEqual([...tv, ...udpIn, ...maps, "-c:v", "copy", "-c:a", "copy", ...initial, ...hls]);
  });
  it("radio never converts", () => {
    const a = ffmpegArgs({ ...o, kind: "RADIO", audioIsAac: false, video: "convert", encoder: "hardware" });
    expect(a).toContain("-vn");
    expect(a).not.toContain("-c:v");
    expect(a).not.toContain("-init_hw_device");
  });
  it("test input with convert uses the conversion args", () => {
    expect(pair(ffmpegArgs({ ...o, kind: "TV", audioIsAac: true, video: "convert", testInput: true }), "-crf", "21")).toBe(true);
  });
  it("encoderTestArgs does a one-frame VAAPI encode to null", () => {
    const a = encoderTestArgs();
    expect(pair(a, "-c:v", "h264_vaapi") && pair(a, "-frames:v", "1")).toBe(true);
    expect(a.slice(-3)).toEqual(["-f", "null", "-"]);
  });
  it("HW_FAULT matches device errors, not source errors", () => {
    expect(HW_FAULT.test("[AVHWDeviceContext @ 0x1] Failed to initialise VAAPI connection")).toBe(true);
    expect(HW_FAULT.test("Failed to create a VAAPI encoder")).toBe(true);
    expect(HW_FAULT.test("udp://@239.1.1.1:5000: Connection timed out")).toBe(false);
    expect(HW_FAULT.test("Invalid data found when processing input")).toBe(false);
  });
});
