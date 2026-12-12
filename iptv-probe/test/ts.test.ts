import { describe, expect, it } from "vitest";
import { hasTsPacket } from "../src/ts.js";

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
