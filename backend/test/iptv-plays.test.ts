import { expect, it } from "vitest";
import { playsOn, sourceQualifies, type Formats } from "../src/iptv/plays.js";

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
  expect(playsOn("TV", f("mpeg2"), f("h264"))).toBe("all");
  expect(playsOn("TV", null, null)).toBe("unchecked");
  expect(playsOn("TV", f("mpeg2"), null)).toBe("lg-only-mpeg2");
  expect(playsOn("TV", f("h265"), f("mpeg2"))).toBe("lg-only-h265");
  expect(playsOn("TV", f("other"), null)).toBe("lg-only-unknown");
  expect(playsOn("TV", null, f("mpeg2"))).toBe("lg-only-unknown");
  expect(playsOn("RADIO", f("none", "other"), null)).toBe("lg-only-unknown");
});
