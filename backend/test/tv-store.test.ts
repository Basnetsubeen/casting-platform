import { describe, expect, it } from "vitest";
import { MemoryTvStore, NameTaken, NotFound, VersionConflict } from "../src/tv/store.js";
import type { ClassJson, ThemeJson } from "../src/tv/schema.js";

const theme: ThemeJson = { colors: { primary: "#111111", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "rounded" };
const cls = (themeId: string): ClassJson => ({ themeId, showWelcome: true, showClock: true, showWeather: true, showAnnouncements: true, tiles: [] });
const rooms = [{ roomNumber: "101", isActive: true, tvClassId: null }, { roomNumber: "102", isActive: true, tvClassId: null }];

describe("MemoryTvStore", () => {
  it("content() defaults to no playlists or documents", async () => {
    const c = await new MemoryTvStore().content();
    expect(c.playlists).toEqual([]); expect(c.documents).toEqual([]);
  });
  it("bumps the version on update and rejects a stale one", async () => {
    const s = new MemoryTvStore(); const t = await s.createTheme("A", theme);
    const t2 = await s.updateTheme(t.id, 1, { name: "B" });
    expect(t2.version).toBe(2);
    await expect(s.updateTheme(t.id, 1, { name: "C" })).rejects.toBeInstanceOf(VersionConflict);
  });
  it("keeps one default class", async () => {
    const s = new MemoryTvStore(); const t = await s.createTheme("T", theme);
    const a = await s.createClass("a", cls(t.id)); const b = await s.createClass("b", cls(t.id));
    await s.setDefault(a.id); await s.setDefault(b.id);
    expect((await s.classes()).filter((c) => c.isDefault).map((c) => c.id)).toEqual([b.id]);
  });
  it("sets and clears room classes and counts changes", async () => {
    const s = new MemoryTvStore({ rooms }); const t = await s.createTheme("T", theme); const c = await s.createClass("c", cls(t.id));
    expect(await s.setRoomClass(["101", "999"], c.id)).toBe(1);
    expect((await s.rooms()).find((r) => r.roomNumber === "101")?.tvClassId).toBe(c.id);
    expect(await s.setRoomClass(["101"], null)).toBe(1);
  });
  it("deletes an override with null", async () => {
    const s = new MemoryTvStore(); const t = await s.createTheme("T", theme); const c = await s.createClass("c", cls(t.id));
    await s.setOverride("tv1", c.id);
    expect(await s.overrides()).toEqual([{ deviceId: "tv1", tvClassId: c.id }]);
    await s.setOverride("tv1", null);
    expect(await s.overrides()).toEqual([]);
  });
});

describe("MemoryTvStore isolation and errors", () => {
  it("returns copies, so later updates don't change what a caller holds", async () => {
    const s = new MemoryTvStore(); const t = await s.createTheme("A", theme);
    await s.updateTheme(t.id, 1, { name: "B" });
    expect(t.name).toBe("A");
    const read = await s.theme(t.id); read!.draft.font = "classic";
    expect((await s.theme(t.id))!.draft.font).toBe("modern");
  });
  it("rejects duplicate names", async () => {
    const s = new MemoryTvStore(); const t = await s.createTheme("A", theme); const t2 = await s.createTheme("B", theme);
    await expect(s.createTheme("A", theme)).rejects.toBeInstanceOf(NameTaken);
    await expect(s.updateTheme(t2.id, 1, { name: "A" })).rejects.toBeInstanceOf(NameTaken);
    const c = await s.createClass("c", cls(t.id));
    await expect(s.createClass("c", cls(t.id))).rejects.toBeInstanceOf(NameTaken);
    expect(c.name).toBe("c");
  });
  it("throws NotFound for an unknown id", async () => {
    const s = new MemoryTvStore();
    await expect(s.updateTheme("x", 1, { name: "B" })).rejects.toBeInstanceOf(NotFound);
    await expect(s.setDefault("x")).rejects.toBeInstanceOf(NotFound);
  });
});
