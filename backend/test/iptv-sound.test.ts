import { expect, it } from "vitest";
import { readSubtitles, readTracks, soundsOf, subtitlesOf, type Subtitle } from "../src/iptv/sound.js";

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

const w = (language: string, over: Partial<Subtitle> = {}): Subtitle => ({ pid: 0x140, language, kind: "teletext", page: 0x888, extra: 0, deaf: false, ...over });
it("offers each language of subtitles once, the clearer kind first, even with a single one", () => {
  const list = subtitlesOf([t("eng"), w("fre"), w("eng"), w("eng", { deaf: true, page: 0x801 }), w("eng", { kind: "dvb", pid: 0x150, page: 1, extra: 1 }), w("eng", { kind: "dvb", pid: 0x151, page: 1, extra: 1 })]);
  expect(list.map((s) => [s.id, s.name, s.kind, s.pid])).toEqual([["eng", "English", "dvb", 0x150], ["fre", "Français", "teletext", 0x140], ["eng-h", "English, hard of hearing", "teletext", 0x140]]);
  expect(soundsOf([t("eng"), w("eng")])).toEqual([]);
  expect(subtitlesOf([t("eng"), t("fra")])).toEqual([]);
});
it("does not offer teletext in letters the TV can't draw, but does offer pictures of them", () => {
  expect(subtitlesOf([w("rus"), w("pol"), w("gre"), w("ell", { kind: "dvb" }), w("swe"), w("und")]).map((s) => s.id)).toEqual(["ell", "pol", "swe", "und"]);
});
it("reads only well-formed subtitles from the probe", () => {
  expect(readSubtitles({})).toEqual([]);
  expect(readSubtitles([null, w("EN"), w("eng", { pid: 0x1fff }), w("eng", { page: 70000 }), { ...w("eng"), kind: "x" }, { ...w("eng"), more: 1 }])).toEqual([w("eng")]);
  expect(readSubtitles(Array.from({ length: 40 }, () => w("eng")))).toHaveLength(16);
});
