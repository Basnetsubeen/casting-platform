import { describe, it, expect } from "vitest";
import { encode, FiasDecoder, fiasDate } from "../src/fias/codec.js";

const gi = { type: "GI", fields: { RN: "101", "G#": "5521", GN: "Basnet", GF: "Subin", GT: "MR" } };

describe("fias codec", () => {
  it("round-trips a guest check-in", () => {
    const buf = encode(gi, "utf-8");
    expect(buf[0]).toBe(0x02);
    expect(buf[buf.length - 1]).toBe(0x03);
    expect(new FiasDecoder("utf-8").push(buf)).toEqual([gi]);
  });

  it("joins frames split across chunks and splits several in one chunk", () => {
    const a = encode(gi, "utf-8");
    const b = encode({ type: "LA", fields: { DA: "261204" } }, "utf-8");
    const d = new FiasDecoder("utf-8");
    expect(d.push(a.subarray(0, 5))).toEqual([]);
    expect(d.push(Buffer.concat([a.subarray(5), b]))).toHaveLength(2);
  });

  it("reads Windows-1252 names", () => {
    const raw = Buffer.concat([Buffer.from([2]), Buffer.from("GI|GNM\xfcller|", "latin1"), Buffer.from([3])]);
    expect(new FiasDecoder("windows-1252").push(raw)[0].fields.GN).toBe("Müller");
    expect(encode({ type: "GI", fields: { GN: "Müller€" } }, "windows-1252").includes(0xfc)).toBe(true);
  });

  it("converts FIAS dates", () => {
    expect(fiasDate("261204")).toBe("2026-12-04");
    expect(fiasDate("")).toBeNull();
  });
});
