import { expect, it } from "vitest";
import { readTracks, soundsOf } from "../src/iptv/sound.js";

const t = (language: string, described = false, pid = 0x101) => ({ pid, language, described });

it("names each language in its own words, old codes included", () => {
  expect(soundsOf([t("eng"), t("fra"), t("ger"), t("jpn")])).toEqual([{ id: "eng", name: "English" }, { id: "fra", name: "Français" }, { id: "ger", name: "Deutsch" }, { id: "jpn", name: "日本語" }]);
});
it("tells apart a commentary, an unnamed track and two of a kind", () => {
  expect(soundsOf([t("eng"), t("eng", true), t("und"), t("eng")]).map((s) => s.id + " " + s.name)).toEqual(["eng English", "eng-2 English, audio description", "und Sound 3", "eng-3 English 2"]);
  expect(soundsOf([t("qaa"), t("xyz")]).map((s) => s.name)).toEqual(["Original", "Sound 2"]);
});
it("offers nothing where there is nothing to choose", () => {
  expect([soundsOf(undefined), soundsOf([]), soundsOf([t("eng")])]).toEqual([[], [], []]);
});
it("reads at most four well-formed tracks from the probe", () => {
  expect(readTracks("x")).toEqual([]);
  expect(readTracks([null, { pid: "1" }, t("EN"), t("eng", false, 0x1fff), { ...t("eng"), extra: 1 }])).toEqual([t("eng")]);
  expect(readTracks(Array.from({ length: 9 }, () => t("eng")))).toHaveLength(4);
});
