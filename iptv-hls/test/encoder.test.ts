import { describe, expect, it, vi } from "vitest";
import { detectEncoder } from "../src/encoder.js";
import { encoderTestArgs } from "../src/ffmpeg.js";

describe("detectEncoder", () => {
  it("no render node → software", () => {
    const run = vi.fn();
    expect(detectEncoder(run, () => false)).toEqual({ encoder: "software", reason: "No video hardware found." });
    expect(run).not.toHaveBeenCalled();
  });

  it("test encode exit 0 → hardware", () => {
    const run = vi.fn(() => ({ status: 0, stderr: "" }));
    expect(detectEncoder(run, () => true)).toEqual({ encoder: "hardware" });
    expect(run).toHaveBeenCalledWith(encoderTestArgs(), 5000);
  });

  it("exit 1 → software", () => {
    expect(detectEncoder(() => ({ status: 1, stderr: "no encoder" }), () => true))
      .toEqual({ encoder: "software", reason: "The video hardware can't encode H.264." });
  });

  it("status null (timeout) → software", () => {
    expect(detectEncoder(() => ({ status: null, stderr: "" }), () => true))
      .toEqual({ encoder: "software", reason: "The video hardware didn't answer in time." });
  });
});
