import { describe, it, expect } from "vitest";
import { classJson, themeJson } from "../src/tv/schema.js";

const tile = (o: object = {}) => ({ id: "a", type: "menus", label: "Menus", icon: "menus", items: "all", ...o });
const cls = (tiles: unknown[]) => ({ themeId: "t1", showWelcome: true, showClock: true, showWeather: false, showAnnouncements: true, tiles });

describe("tv schema", () => {
  it("accepts a valid class", () => expect(classJson.safeParse(cls([tile()])).success).toBe(true));
  it("rejects an unknown tile type", () => expect(classJson.safeParse(cls([tile({ type: "radio" })])).success).toBe(false));
  it("needs exactly one page id on a page tile", () => {
    const p = (items: unknown) => classJson.safeParse(cls([tile({ type: "page", items })])).success;
    expect([p("all"), p(["p1", "p2"]), p(["p1"])]).toEqual([false, false, true]);
  });
  it("needs networkName on a wifi tile", () => {
    expect(classJson.safeParse(cls([tile({ type: "wifi" })])).success).toBe(false);
    expect(classJson.safeParse(cls([tile({ type: "wifi", wifi: { networkName: "X" } })])).success).toBe(true);
  });
  it("accepts a weather tile", () => expect(classJson.safeParse(cls([tile({ type: "weather" })])).success).toBe(true));
  it("rejects duplicate tile ids", () => expect(classJson.safeParse(cls([tile(), tile()])).success).toBe(false));
  it("caps tiles at 12 and labels at 24 chars", () => {
    const many = Array.from({ length: 13 }, (_, i) => tile({ id: `i${i}` }));
    expect(classJson.safeParse(cls(many)).success).toBe(false);
    expect(classJson.safeParse(cls([tile({ label: "x".repeat(25) })])).success).toBe(false);
  });
  it("accepts only #rrggbb colours", () => {
    const t = (primary: string) => themeJson.safeParse({ colors: { primary, secondary: "#000000", tertiary: "#000000", quaternary: "#000000", text: "#FFFFFF" }, font: "modern", tileStyle: "rounded" }).success;
    expect([t("red"), t("#8A6A2F")]).toEqual([false, true]);
  });
  it("rejects fonts and tile styles outside the spec", () => {
    const t = (font: string, tileStyle: string) => themeJson.safeParse({ colors: { primary: "#000000", secondary: "#000000", tertiary: "#000000", quaternary: "#000000", text: "#FFFFFF" }, font, tileStyle }).success;
    expect([t("mono", "rounded"), t("modern", "glass"), t("classic", "pill")]).toEqual([false, false, true]);
  });
  it("accepts media tiles and a theme background video", () => {
    expect(classJson.safeParse(cls([tile({ type: "videos", items: ["p1"] })])).success).toBe(true);
    const th = (backgroundVideoId: unknown) => themeJson.safeParse({ colors: { primary: "#000000", secondary: "#000000", tertiary: "#000000", quaternary: "#000000", text: "#FFFFFF" }, font: "modern", tileStyle: "rounded", backgroundVideoId }).success;
    expect([th("v1"), th(null)]).toEqual([true, true]);
  });
});

describe("liveTv", () => {
  it("defaults to off and accepts lg-native", () => {
    expect(classJson.parse(cls([])).liveTv).toBe("off");
    expect(classJson.parse({ ...cls([]), liveTv: "lg-native" }).liveTv).toBe("lg-native");
    expect(classJson.parse({ ...cls([]), liveTv: "appliance-hls" }).liveTv).toBe("appliance-hls");
  });
  it("rejects an unknown value and accepts an iptv tile", () => {
    expect(classJson.safeParse({ ...cls([]), liveTv: "x" }).success).toBe(false);
    expect(classJson.safeParse(cls([tile({ type: "iptv" })])).success).toBe(true);
    expect(classJson.safeParse(cls([tile({ type: "guest-services" })])).success).toBe(true);
  });
});

it("preserves optional scene settings and rejects invalid schedules", () => {
  const theme = { colors: { primary: "#123456", secondary: "#123456", tertiary: "#123456", quaternary: "#123456", text: "#ffffff" }, font: "modern", tileStyle: "pill" };
  const draft = { ...theme, scene: "auto", dayStart: 7, duskStart: 19, idleSeconds: 60, motion: false };
  expect(themeJson.parse(theme)).toEqual(theme);
  expect(themeJson.parse(draft)).toEqual(draft);
  for (const invalid of [{dayStart: 19}, {duskStart: 24}, {dayStart: -1}, {idleSeconds: 2}, {scene: "unknown"}, {motion: "true"}]) {
    expect(themeJson.safeParse({ ...draft, ...invalid }).success).toBe(false);
  }
});
