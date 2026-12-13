import { expect, it } from "vitest";
import { convertible, playsOn, playsOutsideLg, sourceQualifies, type Formats } from "../src/iptv/plays.js";

const f = (video: Formats["video"], audio: Formats["audio"] = "aac"): Formats => ({ video, audio });

it("TV qualifies on h264 only", () => {
  expect(sourceQualifies("TV", f("h264", "mp2"))).toBe(true);
  expect(sourceQualifies("TV", f("h264", null))).toBe(true);
  for (const v of ["mpeg2", "h265", "other", "none", null] as const) expect(sourceQualifies("TV", f(v))).toBe(false);
  expect(sourceQualifies("TV", null)).toBe(false);
});

it("radio qualifies on any known audio", () => {
  for (const a of ["aac", "mp2", "ac3", "eac3"] as const) expect(sourceQualifies("RADIO", f("none", a))).toBe(true);
  expect(sourceQualifies("RADIO", f("none", "other"))).toBe(false);
  expect(sourceQualifies("RADIO", f("none", null))).toBe(false);
  expect(sourceQualifies("RADIO", null)).toBe(false);
});

it("playsOn", () => {
  expect(playsOn("TV", f("mpeg2"), f("h264"), false)).toBe("all");
  expect(playsOn("TV", f("mpeg2"), f("h264"), true)).toBe("all");
  expect(playsOn("TV", null, null, true)).toBe("unchecked");
  expect(playsOn("TV", f("mpeg2"), null, false)).toBe("lg-only-mpeg2-off");
  expect(playsOn("TV", f("h265"), f("mpeg2"), false)).toBe("lg-only-h265-off");
  expect(playsOn("TV", null, f("mpeg2"), false)).toBe("lg-only-mpeg2-off");
  expect(playsOn("TV", f("other"), f("mpeg2"), false)).toBe("lg-only-unknown");
  expect(playsOn("TV", f("other"), null, true)).toBe("lg-only-unknown");
  expect(playsOn("TV", f("mpeg2"), null, true)).toBe("all-converted");
  expect(playsOn("TV", f("other"), f("h265"), true)).toBe("all-converted");
  expect(playsOn("RADIO", f("none", "other"), null, true)).toBe("lg-only-unknown");
  expect(playsOn("RADIO", f("mpeg2", "other"), null, true)).toBe("lg-only-mpeg2");
});

it("convertible and playsOutsideLg", () => {
  expect(convertible(f("mpeg2"))).toBe(true);
  expect(convertible(f("h265"))).toBe(true);
  expect(convertible(f("h264"))).toBe(false);
  expect(convertible(null)).toBe(false);
  expect(playsOutsideLg("all") && playsOutsideLg("all-converted")).toBe(true);
  expect(playsOutsideLg("lg-only-mpeg2-off")).toBe(false);
});
