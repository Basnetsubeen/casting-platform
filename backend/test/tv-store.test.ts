import { describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { MemoryTvStore, PrismaTvStore, NameTaken, NotFound, VersionConflict } from "../src/tv/store.js";
import type { ClassJson, ThemeJson } from "../src/tv/schema.js";

const theme: ThemeJson = { colors: { primary: "#111111", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "rounded" };
const cls = (themeId: string): ClassJson => ({ themeId, showWelcome: true, showClock: true, showWeather: true, showAnnouncements: true, tiles: [] });
const rooms = [{ roomNumber: "101", isActive: true, tvClassId: null }, { roomNumber: "102", isActive: true, tvClassId: null }];

const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("rolls back the room and earlier TV resets when a later override changed", async () => {
  const target = new URL(url!);
  expect(["127.0.0.1", "localhost"]).toContain(target.hostname);
  expect(target.pathname).toBe("/fleet_scope_test");
  const db = new PrismaClient({ datasourceUrl: url });
  const store = new PrismaTvStore(db);
  const key = randomUUID();
  try {
    const t = await store.createTheme(key, theme);
    const c = await store.createClass(key, cls(t.id));
    const room = await db.room.create({ data: {
      roomNumber: key, chromecastIp: "192.0.2.1", pairingCode: "0000", pairingCodeUntil: new Date(0),
    } });
    const clear = Array.from({ length: 101 }, (_, i) => ({ deviceId: key + i, tvClassId: c.id }));
    await db.tvOverride.createMany({ data: clear });
    const stale = [...clear.slice(0, 100), { ...clear[100], tvClassId: "changed" }];
    await expect(store.setRoomClass([key], c.id, stale)).rejects.toBeInstanceOf(VersionConflict);
    const saved = () => db.room.findUniqueOrThrow({ where: { id: room.id } });
    const remaining = () => db.tvOverride.count({ where: { tvClassId: c.id } });
    expect((await saved()).tvClassId).toBeNull();
    expect(await remaining()).toBe(101);
    expect(await store.setRoomClass([key], c.id, clear)).toBe(1);
    expect((await saved()).tvClassId).toBe(c.id);
    expect(await remaining()).toBe(0);
  } finally {
    try {
      await db.room.deleteMany({ where: { roomNumber: key } });
      await db.tvOverride.deleteMany({ where: { deviceId: { startsWith: key } } });
      await db.tvClass.deleteMany({ where: { name: key } });
      await db.tvTheme.deleteMany({ where: { name: key } });
    } finally {
      await db.$disconnect();
    }
  }
});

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
