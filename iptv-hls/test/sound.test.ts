import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { beforeAll, describe, expect, it } from "vitest";
import { ffmpegArgs } from "../src/ffmpeg.js";
import { oneSound, soundIds } from "../src/sound.js";

const run = async (data: Buffer, want?: string, size = 65_536) => {
  const parts: Buffer[] = [];
  for await (const b of Readable.from((function* () { for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size); })()).pipe(oneSound(want))) parts.push(b as Buffer);
  return Buffer.concat(parts);
};

describe("oneSound", () => {
  it("names tracks by language and numbers the second of a kind", () => {
    expect(soundIds(["eng", "fra", "eng", "eng"])).toEqual(["eng", "fra", "eng-2", "eng-3"]);
  });
  it("passes anything that is not a TV stream, whole", async () => {
    for (const data of [Buffer.from([0x47]), Buffer.alloc(0), Buffer.from("not a stream ".repeat(90)), Buffer.alloc(188 * 3 + 7, 0x47)]) expect((await run(data, "fra", 100)).equals(data)).toBe(true);
  });
});

describe.skipIf(spawnSync("ffmpeg", ["-version"]).status !== 0)("oneSound with a real stream", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "iptv-sound-")), ff = (...args: string[]) => spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { cwd: dir, maxBuffer: 1 << 26 });
  let seg: Buffer;
  beforeAll(() => {
    ff("-f", "lavfi", "-i", "testsrc2=size=160x90:rate=25", ...["440", "880", "1760"].flatMap((f) => ["-f", "lavfi", "-i", `sine=frequency=${f}`]),
      "-map", "0:v", "-map", "1:a", "-map", "2:a", "-map", "3:a", "-t", "3", "-c:v", "libx264", "-g", "25", "-c:a", "aac",
      "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=fra", "-metadata:s:a:2", "language=eng", "-f", "mpegts", "all.ts");
    seg = readFileSync(path.join(dir, "all.ts"));
  });
  /** The tone a decoder hears, counted from its waves. */
  const tone = (data: Buffer) => {
    const pcm = spawnSync("ffmpeg", ["-loglevel", "error", "-i", "pipe:0", "-map", "0:a", "-f", "s16le", "-ac", "1", "-ar", "8000", "pipe:1"], { input: data, maxBuffer: 1 << 26 });
    let waves = 0;
    for (let i = 2; i + 1 < pcm.stdout.length; i += 2) if (pcm.stdout.readInt16LE(i - 2) < 0 && pcm.stdout.readInt16LE(i) >= 0) waves++;
    return { hz: Math.round((waves * 16_000) / pcm.stdout.length / 20) * 20, errors: pcm.stderr.toString() };
  };
  it("leaves the wanted track and nothing of the others", async () => {
    for (const [want, hz] of [[undefined, 440], ["eng", 440], ["fra", 880], ["eng-2", 1760], ["deu", 440]] as const) {
      // Odd sizes: a packet or a table can be cut anywhere.
      const out = await run(seg, want, 1013);
      expect(out.length % 188).toBe(0);
      expect(tone(out)).toEqual({ hz, errors: "" });
      const pids = new Set<number>();
      for (let i = 0; i < out.length; i += 188) pids.add(out.readUInt16BE(i + 1) & 0x1fff);
      expect([0x101, 0x102, 0x103].filter((p) => pids.has(p))).toHaveLength(1);
    }
  });
  it("passes a stream with one track unchanged", async () => {
    const one = await run(seg, "fra");
    expect((await run(one, "eng")).equals(one)).toBe(true);
  });
  it("asks FFmpeg for exactly the tracks that were heard", () => {
    const args = ffmpegArgs({ source: "udp://239.1.1.5:1234", ifaceAddress: "10.0.0.2", outDir: "/o", kind: "TV", audioIsAac: true, sounds: [0x101, 0x102] });
    expect(args.join(" ")).toContain("-map 0:v:0? -map 0:i:0x101? -map 0:i:0x102? -c:v copy -c:a aac -b:a 128k -ac 2 -max_interleave_delta 500000");
    expect(ffmpegArgs({ source: "udp://239.1.1.5:1234", ifaceAddress: "10.0.0.2", outDir: "/o", kind: "RADIO", audioIsAac: true, sounds: [0x101, 0x102] }).join(" ")).toContain("-map 0:v:0? -map 0:a:0?");
  });
});
