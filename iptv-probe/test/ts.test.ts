import { describe, expect, it } from "vitest";
import { FormatReader, hasTsPacket } from "../src/ts.js";
import { es, pat, pmt } from "./psi.js";

const ts = (n = 1) => Buffer.concat(Array.from({ length: n }, () => Buffer.alloc(188, 0).fill(0x47, 0, 1)));
const rtp = (cc: number, payload: Buffer) => {
  const h = Buffer.alloc(12 + 4 * cc);
  h[0] = 0x80 | cc;
  return Buffer.concat([h, payload]);
};

describe("hasTsPacket", () => {
  it("accepts raw TS", () => {
    expect(hasTsPacket(ts(), false)).toBe(true);
    expect(hasTsPacket(ts(7), false)).toBe(true);
  });
  it("accepts RTP with and without CSRCs", () => {
    expect(hasTsPacket(rtp(0, ts(2)), true)).toBe(true);
    expect(hasTsPacket(rtp(2, ts()), true)).toBe(true);
  });
  it("skips RTP padding", () => {
    const padded = (pad: number) => {
      const b = rtp(0, Buffer.concat([ts(), Buffer.alloc(pad, 0)]));
      b[0] |= 0x20;
      b[b.length - 1] = pad;
      return b;
    };
    expect(hasTsPacket(padded(4), true)).toBe(true);
    const bad = padded(4);
    bad[bad.length - 1] = 0; // a padding count of 0 is invalid
    expect(hasTsPacket(bad, true)).toBe(false);
    const huge = padded(4);
    huge[huge.length - 1] = 255; // more padding than payload
    expect(hasTsPacket(huge, true)).toBe(false);
  });
  it("rejects junk", () => {
    expect(hasTsPacket(Buffer.alloc(188, 1), false)).toBe(false);
    const bad = ts(2);
    bad[188] = 0;
    expect(hasTsPacket(bad, false)).toBe(false);
    expect(hasTsPacket(Buffer.alloc(0), false)).toBe(false);
    expect(hasTsPacket(ts(), true)).toBe(false);
  });
});

const fmt = (...pkts: Buffer[]) => {
  const r = new FormatReader();
  r.push(Buffer.concat(pkts), false);
  return r.get();
};

describe("FormatReader", () => {
  it("reads h264 + aac", () => {
    expect(fmt(pat(), pmt(es(0x1b, 0x101), es(0x0f, 0x102)))).toEqual({ video: "h264", audio: "aac" });
  });
  it("maps video and audio stream types", () => {
    expect(fmt(pat(), pmt(es(0x24, 0x101))).video).toBe("h265");
    expect(fmt(pat(), pmt(es(0x02, 0x101))).video).toBe("mpeg2");
    expect(fmt(pat(), pmt(es(0x1b, 0x101), es(0x03, 0x102))).audio).toBe("mp2");
    expect(fmt(pat(), pmt(es(0x1b, 0x101), es(0x81, 0x102))).audio).toBe("ac3");
    expect(fmt(pat(), pmt(es(0x1b, 0x101), es(0x87, 0x102))).audio).toBe("eac3");
  });
  it("reads AC-3 / E-AC-3 from private-data descriptors", () => {
    expect(fmt(pat(), pmt(es(0x1b, 0x101), es(0x06, 0x102, [0x6a, 0]))).audio).toBe("ac3");
    expect(fmt(pat(), pmt(es(0x1b, 0x101), es(0x06, 0x102, [0x7a, 0]))).audio).toBe("eac3");
    expect(fmt(pat(), pmt(es(0x1b, 0x101), es(0x06, 0x102))).audio).toBe("other");
    expect(fmt(pat(), pmt(es(0x1b, 0x101), es(0x06, 0x102, [0x59, 0]))).audio).toBeNull(); // subtitles, not audio
  });
  it("audio-only has video none", () => {
    expect(fmt(pat(), pmt(es(0x0f, 0x102)))).toEqual({ video: "none", audio: "aac" });
  });
  it("is null until PAT and PMT are both seen, and for junk", () => {
    expect(fmt(pat())).toBeNull();
    expect(fmt(pmt(es(0x1b, 0x101)))).toBeNull();
    expect(fmt(Buffer.alloc(188, 1))).toBeNull();
  });
  it("reads a PMT split over two TS packets", () => {
    const filler = Array.from({ length: 30 }, (_, i) => es(0x0b, 0x200 + i)); // pushes the section past one packet
    const big = pmt(...filler, es(0x1b, 0x101), es(0x0f, 0x102));
    expect(big.length).toBe(376);
    expect(fmt(pat(), big)).toEqual({ video: "h264", audio: "aac" });
  });
  it("reads RTP-wrapped packets", () => {
    const r = new FormatReader();
    r.push(rtp(0, pat()), true);
    r.push(rtp(1, pmt(es(0x1b, 0x101), es(0x0f, 0x102))), true);
    expect(r.get()).toEqual({ video: "h264", audio: "aac" });
  });
});
