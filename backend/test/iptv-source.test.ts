import { expect, it } from "vitest";
import { parseSource } from "../src/iptv/source.js";

it("normalises multicast sources", () => {
  expect(parseSource("udp://@239.1.1.5:1234")).toBe("udp://239.1.1.5:1234");
  expect(parseSource("rtp://239.255.0.1:5000")).toBe("rtp://239.255.0.1:5000");
});

it("refuses anything else", () => {
  for (const bad of ["http://x/a.m3u8", "udp://10.0.0.1:1234", "udp://240.0.0.1:1", "udp://239.1.1.1:0", "udp://239.1.1.1:70000", "udp://u:p@239.1.1.1:1", "udp://239.1.1.1:1/path", "udp://239.1.1.1"]) {
    expect(parseSource(bad), bad).toBeNull();
  }
});
