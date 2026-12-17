import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkFile, DAMAGED, NOT_H264, STUTTER_WARNING, UNSUPPORTED } from "../src/media/sniff.js";

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const box = (type: string, ...kids: Buffer[]) => {
  const body = Buffer.concat(kids);
  return Buffer.concat([u32(8 + body.length), Buffer.from(type, "latin1"), body]);
};
const ftyp = () => box("ftyp", Buffer.from("isom", "latin1"), u32(0), Buffer.from("isomavc1", "latin1"));
// tkhd built field by field from the spec layout (v0: 32-bit times, v1: 64-bit times and duration).
const tkhdBody = (version: 0 | 1, w: number, h: number) => {
  const t = version ? 8 : 4;
  return Buffer.concat([
    Buffer.from([version, 0, 0, 3]), Buffer.alloc(t * 2), u32(1), u32(0), Buffer.alloc(t), // flags, times, id, reserved, duration
    Buffer.alloc(8 + 2 + 2 + 2 + 2 + 36), u32(w * 65536), u32(h * 65536),
  ]);
};
const trak = (handler: string, entry: string, w = 0, h = 0, version: 0 | 1 = 0) => {
  const tkhd = tkhdBody(version, w, h);
  const hdlr = Buffer.concat([u32(0), u32(0), Buffer.from(handler, "latin1"), Buffer.alloc(13)]);
  const stsd = Buffer.concat([u32(0), u32(1), box(entry, Buffer.alloc(8))]);
  return box("trak", box("tkhd", tkhd), box("mdia", box("hdlr", hdlr), box("minf", box("stbl", box("stsd", stsd)))));
};
const mdat = () => box("mdat", Buffer.alloc(16));
const video = (entry: string, w: number, h: number, faststart = true, version: 0 | 1 = 0) => {
  const moov = box("moov", trak("vide", entry, w, h, version));
  return Buffer.concat(faststart ? [ftyp(), moov, mdat()] : [ftyp(), mdat(), moov]);
};
const ok = (kind: string, mime: string, ext: string, warnings: string[] = []) => ({ ok: true, kind, mime, ext, warnings });

const fixtures: Record<string, [Buffer, unknown]> = {
  jpeg: [Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), ok("IMAGE", "image/jpeg", "jpg")],
  png: [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), ok("IMAGE", "image/png", "png")],
  webp: [Buffer.concat([Buffer.from("RIFF"), u32(4), Buffer.from("WEBP")]), ok("IMAGE", "image/webp", "webp")],
  pdf: [Buffer.from("%PDF-1.7\n"), ok("PDF", "application/pdf", "pdf")],
  "mp3 (ID3)": [Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00"), ok("AUDIO", "audio/mpeg", "mp3")],
  "mp3 (frame sync)": [Buffer.from([0xff, 0xfb, 0x90, 0x00]), ok("AUDIO", "audio/mpeg", "mp3")],
  "aac adts": [Buffer.from([0xff, 0xf1, 0x50, 0x80]), ok("AUDIO", "audio/aac", "aac")],
  m4a: [Buffer.concat([ftyp(), box("moov", trak("soun", "mp4a")), mdat()]), ok("AUDIO", "audio/mp4", "m4a")],
  "h264 fast start 1080p": [video("avc1", 1920, 1080), ok("VIDEO", "video/mp4", "mp4")],
  "h264 moov at end": [video("avc1", 1920, 1080, false), ok("VIDEO", "video/mp4", "mp4", [STUTTER_WARNING])],
  "h264 4k": [video("avc1", 3840, 2160), ok("VIDEO", "video/mp4", "mp4", [STUTTER_WARNING])],
  "h264 tkhd v1 1080p": [video("avc1", 1920, 1080, true, 1), ok("VIDEO", "video/mp4", "mp4")],
  "h264 tkhd v1 4k": [video("avc1", 3840, 2160, true, 1), ok("VIDEO", "video/mp4", "mp4", [STUTTER_WARNING])],
  "utf-16 text with BOM": [Buffer.from([0xff, 0xfe, 0x3c, 0x00]), { ok: false, message: UNSUPPORTED }],
  "invalid frame sync": [Buffer.from([0xff, 0xe0, 0x00, 0x00]), { ok: false, message: UNSUPPORTED }],
  hevc: [video("hvc1", 1920, 1080), { ok: false, message: NOT_H264 }],
  "html renamed": [Buffer.from("<!doctype html><html></html>"), { ok: false, message: UNSUPPORTED }],
  svg: [Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), { ok: false, message: UNSUPPORTED }],
  "truncated mp4": [Buffer.concat([ftyp(), u32(5000), Buffer.from("moov"), Buffer.alloc(40)]), { ok: false, message: DAMAGED }],
  "mp4 without moov": [Buffer.concat([ftyp(), mdat()]), { ok: false, message: DAMAGED }],
  "empty file": [Buffer.alloc(0), { ok: false, message: UNSUPPORTED }],
};

let dir: string;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "sniff-")); });
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

describe("checkFile", () => {
  it("rejects a moov with more boxes than the cap", async () => {
    const p = join(dir, "many");
    await writeFile(p, Buffer.concat([ftyp(), box("moov", ...Array.from({ length: 20 }, () => box("free")))]));
    expect(await checkFile(p, 10)).toEqual({ ok: false, message: DAMAGED });
  });

  for (const [name, [bytes, expected]] of Object.entries(fixtures)) {
    it(name, async () => {
      const p = join(dir, name.replace(/\W/g, "_"));
      await writeFile(p, bytes);
      expect(await checkFile(p)).toEqual(expected);
    });
  }
});
