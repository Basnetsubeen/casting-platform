import { describe, it, expect } from "vitest";
import { mediaUsage } from "../src/media/usage.js";
import type { MediaItem, Playlist } from "../src/media/store.js";
import type { ClassJson, ThemeJson } from "../src/tv/schema.js";

const item = (id: string, o: Partial<MediaItem> = {}): MediaItem => ({ id, title: id, description: null, url: "", type: "IMAGE", category: "General", isActive: true, sortOrder: 0, uploaded: true, fileName: null, mime: null, bytes: null, posterId: null, ...o });
const cj = (tiles: ClassJson["tiles"]): ClassJson => ({ themeId: "t", showWelcome: true, showClock: true, showWeather: false, showAnnouncements: true, tiles });
const tile = (type: ClassJson["tiles"][number]["type"], label: string, items: "all" | string[]) => ({ id: label, type, label, icon: "x", items });
const theme = (backgroundVideoId?: string): ThemeJson => ({ colors: { primary: "#000000", secondary: "#000000", tertiary: "#000000", quaternary: "#000000", text: "#ffffff" }, font: "modern", tileStyle: "rounded", backgroundVideoId });
const base = { items: [item("i1", { title: "Welcome" }), item("v1", { type: "VIDEO" }), item("d1", { type: "PDF" })], playlists: [] as Playlist[], classes: [], themes: [] };
const use = (kind: "item" | "playlist", id: string, ctx: Partial<typeof base> & { classes?: { name: string; draft: ClassJson; published: ClassJson | null }[]; themes?: { name: string; draft: ThemeJson; published: ThemeJson | null }[] }) => mediaUsage({ kind, id }, { ...base, ...ctx } as never);

describe("mediaUsage", () => {
  it("lists each playlist containing the item", () => {
    const playlists: Playlist[] = [{ id: "p1", name: "Spa", kind: "VIDEO", itemIds: ["v1"] }, { id: "p2", name: "Lobby", kind: "VIDEO", itemIds: ["v1"] }];
    expect(use("item", "v1", { playlists })).toEqual(['Playlist "Spa"', 'Playlist "Lobby"']);
  });
  it("lists posters", () => {
    expect(use("item", "i1", { items: [...base.items, item("v2", { title: "Tour", posterId: "i1" })] })).toEqual(['Poster of "Tour"']);
  });
  it("gallery tile in draft only", () => {
    const classes = [{ name: "Standard", draft: cj([tile("gallery", "Posters", ["i1"])]), published: null }];
    expect(use("item", "i1", { classes })).toEqual(['Tile "Posters" in class "Standard"']);
  });
  it("documents tile picking a PDF", () => {
    const classes = [{ name: "Standard", draft: cj([tile("documents", "Docs", ["d1"])]), published: null }];
    expect(use("item", "d1", { classes })).toEqual(['Tile "Docs" in class "Standard"']);
  });
  it("videos tile picking a playlist, published only, no duplicate when both match", () => {
    const t = cj([tile("videos", "Videos", ["p1"])]);
    expect(use("playlist", "p1", { classes: [{ name: "Standard", draft: cj([]), published: t }] })).toEqual(['Tile "Videos" in class "Standard"']);
    expect(use("playlist", "p1", { classes: [{ name: "Standard", draft: t, published: t }] })).toHaveLength(1);
  });
  it("theme background video", () => {
    expect(use("item", "v1", { themes: [{ name: "Corporate blue", draft: theme("v1"), published: null }] })).toEqual(['Background of theme "Corporate blue"']);
  });
  it("tiles listing all do not count; unused is empty", () => {
    const classes = [{ name: "Standard", draft: cj([tile("gallery", "All", "all")]), published: null }];
    expect(use("item", "i1", { classes })).toEqual([]);
  });
});
