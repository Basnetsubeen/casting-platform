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
    expect(d.push(Buffer.concat([a.subarray(5), b]))).toEqual([gi, { type: "LA", fields: { DA: "261204" } }]);
    const bytewise = new FiasDecoder("utf-8");
    const got = [...a].flatMap((x) => bytewise.push(Buffer.from([x])));
    expect(got).toEqual([gi]);
  });

  it("skips garbage between frames", () => {
    const d = new FiasDecoder("utf-8");
    const out = d.push(Buffer.concat([Buffer.from("junk"), encode(gi, "utf-8"), Buffer.from("\r\n"), encode(gi, "utf-8")]));
    expect(out).toEqual([gi, gi]);
  });

  it("resyncs on a stray STX", () => {
    const raw = Buffer.concat([Buffer.from([2]), Buffer.from("GI|RN1"), Buffer.from([2]), Buffer.from("GO|RN101|G#9|"), Buffer.from([3])]);
    const out = new FiasDecoder("utf-8").push(raw);
    expect(out).toEqual([{ type: "GO", fields: { RN: "101", "G#": "9" } }]);
  });

  it("drops an oversized unterminated frame", () => {
    const d = new FiasDecoder("utf-8");
    d.push(Buffer.concat([Buffer.from([2]), Buffer.alloc(70000, 0x41)]));
    expect((d as unknown as { buf: Buffer }).buf.length).toBe(0);
    expect(d.push(encode(gi, "utf-8"))).toEqual([gi]);
  });

  it("keeps a valid partial frame after junk and a stray STX", () => {
    const d = new FiasDecoder("utf-8");
    d.push(Buffer.concat([Buffer.from([2]), Buffer.from("junk"), Buffer.from([2]), Buffer.from("GO|RN1")]));
    expect(d.push(Buffer.from("01|\x03"))).toEqual([{ type: "GO", fields: { RN: "101" } }]);
  });

  it("strips frame characters from values", () => {
    const out = new FiasDecoder("utf-8").push(encode({ type: "GI", fields: { GN: "a|b\x02c\x03d" } }, "utf-8"));
    expect(out).toEqual([{ type: "GI", fields: { GN: "abcd" } }]);
  });

  it("reads Windows-1252 names", () => {
    const raw = Buffer.concat([Buffer.from([2]), Buffer.from("GI|GNM\xfcller|", "latin1"), Buffer.from([3])]);
    expect(new FiasDecoder("windows-1252").push(raw)[0].fields.GN).toBe("Müller");
    expect(encode({ type: "GI", fields: { GN: "Müller€" } }, "windows-1252").includes(0xfc)).toBe(true);
  });

  it("converts FIAS dates", () => {
    expect(fiasDate("261204")).toBe("2026-12-04");
    expect(fiasDate("")).toBeNull();
    expect(fiasDate("269999")).toBeNull();
    expect(fiasDate("260230")).toBeNull();
    expect(fiasDate("260001")).toBeNull();
    expect(fiasDate("260100")).toBeNull();
    expect(fiasDate("240229")).toBe("2024-02-29");
  });
});
