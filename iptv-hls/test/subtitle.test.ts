import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Subtitles, type SubtitleTrack } from "../src/subtitle.js";
import { broadcast, pictureDescriptor, teletextDescriptor, teletextPage, type Added } from "./broadcast.js";

const SECOND = 90_000, PMT = 0x1000;
const track = (over: Partial<SubtitleTrack> = {}): SubtitleTrack => ({ id: "eng", pid: 0x140, kind: "teletext", page: 0x888, extra: 0, ...over });

/** A TV stream with a picture every second, the way FFmpeg writes it. */
async function stream(added: Added[], first = 5 * SECOND, seconds = 4): Promise<Buffer> {
  const packet = (pid: number, head: number[], body: Buffer) => {
    const p = Buffer.alloc(188, 0xff);
    p.set([0x47, 0x40 | (pid >> 8), pid & 255, ...head]);
    body.copy(p, 4 + head.length - 1);
    return p;
  };
  const table = Buffer.alloc(184, 0xff);
  Buffer.from([0, 2, 0xb0, 0x17, 0, 1, 0xc1, 0, 0, 0xe1, 0, 0xf0, 0, 0x1b, 0xe1, 0, 0xf0, 0, 0x0f, 0xe1, 1, 0xf0, 0, 0, 0, 0, 0]).copy(table);
  const pat = Buffer.alloc(184, 0xff);
  Buffer.from([0, 0, 0xb0, 0x0d, 0, 1, 0xc1, 0, 0, 0, 1, 0xf0, 0, 0, 0, 0, 0]).copy(pat);
  const out = [packet(0, [0x10], pat), packet(PMT, [0x10], table)];
  for (let s = 0; s < seconds; s++) {
    const pts = (first + s * SECOND) % 2 ** 33, clock = pts, hi = Math.floor(clock / 2);
    const n = (shift: number, mask: number) => Math.floor(pts / 2 ** shift) & mask;
    out.push(packet(0x100, [0x30, 7, 0x10, hi >>> 24, (hi >> 16) & 255, (hi >> 8) & 255, hi & 255, (clock & 1) << 7, 0],
      Buffer.from([0, 0, 1, 0xe0, 0, 0, 0x80, 0x80, 5, 0x21 | (n(30, 7) << 1), n(22, 255), 1 | (n(15, 127) << 1), n(7, 255), 1 | (n(0, 127) << 1), 1, 2, 3])));
  }
  const t = broadcast(added), parts: Buffer[] = [];
  t.on("data", (b: Buffer) => parts.push(b));
  t.end(Buffer.concat(out));
  await new Promise((r) => t.once("end", r));
  return Buffer.concat(parts);
}
const once = (unit: Buffer) => { let sent = false; return () => (sent ? [] : ((sent = true), [unit])); };
const segment = (data: Buffer) => { const f = path.join(mkdtempSync(path.join(os.tmpdir(), "subs-")), "seg0.ts"); writeFileSync(f, data); return f; };
const said = (text: string | undefined) => JSON.parse(text!) as { start: number; tracks: SubtitleTrack[]; units: [number, number, string][] };

describe("the subtitles of a channel", () => {
  it("gives each piece of the picture its subtitles, on the picture's own clock", async () => {
    const page = teletextPage(0x888, [{ row: 20, text: "Hello" }]), data = await stream([{ pid: 0x140, descriptor: teletextDescriptor("eng", 0x888), at: once(page) }]);
    const s = new Subtitles([track()]);
    for (let i = 0; i < data.length; i += 100) s.push(data.subarray(i, i + 100)); // a pipe cuts anywhere
    const got = said(s.take(segment(data)));
    expect(got).toMatchObject({ start: 5 * SECOND, tracks: [track()] });
    expect(got.units.map(([pid, pts]) => [pid, pts])).toEqual([[0x140, 5 * SECOND]]);
    expect(said(s.take(segment(data))).units).toEqual([]);
  });

  it("leaves out the other teletext pages, which are most of the data", async () => {
    const both = Buffer.concat([teletextPage(0x100, [{ row: 1, text: "News" }, { row: 2, text: "Sport" }]), teletextPage(0x801, [{ row: 3, text: "Other" }]).subarray(1), teletextPage(0x888, [{ row: 20, text: "Hello" }]).subarray(1)]);
    const data = await stream([{ pid: 0x140, descriptor: teletextDescriptor("eng", 0x888), at: once(both) }]), s = new Subtitles([track()]);
    s.push(data);
    const kept = Buffer.from(said(s.take(segment(data))).units[0][2], "base64");
    expect(kept.length).toBe(2 * 46); // the page's own header and its one row
  });

  it("keeps two streams apart when FFmpeg numbers them again", async () => {
    const added = [{ pid: 0x101 + 1, descriptor: teletextDescriptor("eng", 0x888), at: once(teletextPage(0x888, [])) }, { pid: 0x101 + 2, descriptor: pictureDescriptor("fra"), at: once(Buffer.from([0x20, 0, 0x0f, 0x80, 0, 1, 0, 0, 0xff])) }];
    const data = await stream(added), s = new Subtitles([track({ pid: 900 }), track({ id: "fra", pid: 901, kind: "dvb", page: 1, extra: 1 })]);
    s.push(data);
    expect(said(s.take(segment(data))).units.map((u) => u[0])).toEqual([900, 901]);
  });

  it("gives nothing rather than the wrong language when a stream is missing", async () => {
    const data = await stream([{ pid: 0x102, descriptor: pictureDescriptor("fra"), at: once(Buffer.from([0x20, 0, 0x0f, 0x80, 0, 1, 0, 0, 0xff])) }]);
    const s = new Subtitles([track({ pid: 900 }), track({ id: "fra", pid: 901, kind: "dvb", page: 1, extra: 1 })]);
    s.push(data);
    expect(said(s.take(segment(data))).units).toEqual([]);
  });

  it("does not keep more than a screen can use, and survives rubbish", async () => {
    let n = 0;
    const data = await stream([{ pid: 0x102, descriptor: pictureDescriptor("fra"), at: () => Array.from({ length: 200 }, () => Buffer.concat([Buffer.from([0x20, 0, 0x0f, n++ & 255]), Buffer.alloc(20_000, 7)])) }], 0, 4);
    const s = new Subtitles([track({ kind: "dvb", page: 1, extra: 1 })]);
    s.push(Buffer.from("not a TV stream at all"));
    s.push(data);
    const text = s.take(segment(data))!;
    expect(text.length).toBeLessThan(3 * 1024 * 1024);
    expect(said(text).units.length).toBeGreaterThan(10);
    expect(new Subtitles([track()]).take("/no/such/file")).toBeUndefined();
  });
});
