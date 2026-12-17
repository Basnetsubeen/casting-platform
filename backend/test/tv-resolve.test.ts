import { describe, expect, it } from "vitest";
import { buildHome, emptyTiles, resolveClass } from "../src/tv/resolve.js";
import type { ClassRow, Content, PublicMedia, PublicPlaylist } from "../src/tv/store.js";
import type { ClassJson, ThemeJson, Tile } from "../src/tv/schema.js";

const theme: ThemeJson = { colors: { primary: "#111111", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "rounded" };
const json = (tiles: Tile[] = [], over: Partial<ClassJson> = {}): ClassJson => ({ themeId: "t", showWelcome: true, showClock: true, showWeather: false, showAnnouncements: true, liveTv: "off", tiles, ...over });
const row = (id: string, o: Partial<ClassRow> = {}): ClassRow => ({ id, name: id, version: 1, isDefault: false, draft: json(), published: json(), publishedAt: new Date(), ...o });
const svc = (id: string) => ({ id, name: id, description: null, category: "c", phoneNumber: null, email: null, hours: null, iconUrl: null, isActive: true, sortOrder: 0 });
const content = (o: Partial<Content> = {}): Content => ({ menus: [], services: [], events: [], pages: [], gallery: [], announcements: [], playlists: [], documents: [], ...o });
const tile = (o: Partial<Tile> & Pick<Tile, "id" | "type">): Tile => ({ label: o.id, icon: "x", items: "all", ...o });

const media = (id: string, type: string): PublicMedia => ({ id, title: id, description: null, url: `/media/files/${id}`, type, category: "c", isActive: true, sortOrder: 0, posterUrl: null });
const pl = (id: string, kind: "VIDEO" | "AUDIO", n = 1): PublicPlaylist => ({ id, name: id, kind, items: Array.from({ length: n }, (_, i) => media(`${id}-${i}`, kind)) });

describe("resolveClass", () => {
  const classes = [row("def", { isDefault: true }), row("roomc"), row("tvc")];
  const rooms = [{ roomNumber: "101", isActive: true, tvClassId: "roomc" }];
  const overrides = [{ deviceId: "d1", tvClassId: "tvc" }];
  const themes = [{ id: "t", published: theme }];
  it("prefers the TV override, then the room, then the default", () => {
    expect(resolveClass({ classes, themes, rooms, overrides, room: "101", tv: "d1" })?.id).toBe("tvc");
    expect(resolveClass({ classes, themes, rooms, overrides, room: "101", tv: "d2" })?.id).toBe("roomc");
    expect(resolveClass({ classes, themes, rooms, overrides, room: "202" })?.id).toBe("def");
  });
  it("uses the default for an unknown room", () => {
    expect(resolveClass({ classes, themes, rooms, overrides, room: "999" })?.id).toBe("def");
  });
  it("skips a class with no published version", () => {
    const cs = [row("def", { isDefault: true }), row("draftonly", { published: null })];
    const rs = [{ roomNumber: "101", isActive: true, tvClassId: "draftonly" }];
    expect(resolveClass({ classes: cs, themes, rooms: rs, overrides: [], room: "101" })?.id).toBe("def");
  });
  it("room class whose theme is unpublished falls back to the default class", () => {
    const cs = [row("def", { isDefault: true }), row("roomc", { published: json([], { themeId: "draft-theme" }) })];
    const ts = [...themes, { id: "draft-theme", published: null }];
    expect(resolveClass({ classes: cs, themes: ts, rooms, overrides: [], room: "101" })?.id).toBe("def");
  });
  it("returns null when no default is published", () => {
    expect(resolveClass({ classes: [row("def", { isDefault: true, published: null })], themes, rooms: [], overrides: [] })).toBeNull();
  });
});

describe("buildHome", () => {
  it("picks items in the chosen order and skips missing ones", () => {
    const home = buildHome("C", json([tile({ id: "a", type: "services", items: ["s3", "gone", "s1"] })]), theme, content({ services: [svc("s1"), svc("s2"), svc("s3")] }));
    expect(home.tiles[0].items.map((i: any) => i.id)).toEqual(["s3", "s1"]);
    expect(home.className).toBe("C");
  });
  it("uses every active item for 'all'", () => {
    const home = buildHome("C", json([tile({ id: "a", type: "services" })]), theme, content({ services: [svc("s1"), svc("s2")] }));
    expect(home.tiles[0].items).toHaveLength(2);
  });
  it("hides a tile whose picked items are all gone", () => {
    const cls = json([tile({ id: "a", type: "services", items: ["gone"] })]);
    expect(buildHome("C", cls, theme, content()).tiles).toEqual([]);
    expect(emptyTiles(cls, content())).toEqual(["a"]);
  });
  it("never hides cast or wifi tiles", () => {
    const cls = json([tile({ id: "c", type: "cast" }), tile({ id: "w", type: "wifi", wifi: { networkName: "N" } })]);
    const home = buildHome("C", cls, theme, content());
    expect(home.tiles.map((t) => t.id)).toEqual(["c", "w"]);
    expect(home.tiles[1].wifi).toEqual({ networkName: "N" });
    expect(home.tiles[0].items).toEqual([]);
    expect(emptyTiles(cls, content())).toEqual([]);
  });
  it("never hides the weather tile (it has no items)", () => {
    const cls = json([tile({ id: "w", type: "weather" })]);
    expect(buildHome("C", cls, theme, content()).tiles.map((t) => [t.id, t.type])).toEqual([["w", "weather"]]);
    expect(emptyTiles(cls, content())).toEqual([]);
  });
  it("sends a page without content", () => {
    const page = { id: "p1", title: "T", slug: "t", backgroundColor: null, textColor: null, isActive: true, sortOrder: 0, content: "secret" };
    const home = buildHome("C", json([tile({ id: "p", type: "page", items: ["p1"] })]), theme, content({ pages: [page] }));
    expect(home.tiles[0].items[0]).not.toHaveProperty("content");
  });
  it("leaves announcements out when the class turns them off", () => {
    const ann = { id: "n", title: "t", message: "m", priority: "normal", isActive: true, startDate: null, endDate: null, backgroundColor: null, textColor: null };
    expect(buildHome("C", json([], { showAnnouncements: false }), theme, content({ announcements: [ann] })).announcements).toEqual([]);
    expect(buildHome("C", json([]), theme, content({ announcements: [ann] })).announcements).toHaveLength(1);
  });
});

describe("media tiles", () => {
  it("videos 'all' lists only VIDEO playlists with items", () => {
    const home = buildHome("C", json([tile({ id: "v", type: "videos" })]), theme, content({ playlists: [pl("v1", "VIDEO"), pl("a1", "AUDIO"), pl("v0", "VIDEO", 0)] }));
    expect(home.tiles[0].items.map((i: any) => i.id)).toEqual(["v1"]);
  });
  it("hides a music tile with no playlists left and reports it", () => {
    const cls = json([tile({ id: "m", type: "music", items: ["e"] })]);
    const c = content({ playlists: [pl("e", "AUDIO", 0)] });
    expect(buildHome("C", cls, theme, c).tiles).toEqual([]);
    expect(emptyTiles(cls, c)).toEqual(["m"]);
  });
  it("documents tile picks PDFs by id", () => {
    const home = buildHome("C", json([tile({ id: "d", type: "documents", items: ["p2"] })]), theme, content({ documents: [media("p1", "PDF"), media("p2", "PDF")] }));
    expect(home.tiles[0].items.map((i: any) => i.id)).toEqual(["p2"]);
  });
  it("gallery pool excludes VIDEO rows", () => {
    const home = buildHome("C", json([tile({ id: "g", type: "gallery" })]), theme, content({ gallery: [media("i1", "IMAGE"), media("v1", "VIDEO")] }));
    expect(home.tiles[0].items.map((i: any) => i.id)).toEqual(["i1"]);
  });
});

describe("iptv tile", () => {
  const t = tile({ id: "l", type: "iptv", items: ["x"] });
  it("is hidden when liveTv is off", () => {
    expect(buildHome("C", json([t], { liveTv: "off" }), theme, content()).tiles).toEqual([]);
  });
  it("shows with no items when liveTv is lg-native, and reports liveTv", () => {
    const home = buildHome("C", json([t], { liveTv: "lg-native" }), theme, content());
    expect(home.liveTv).toBe("lg-native");
    expect(home.tiles.map((x) => [x.type, x.items])).toEqual([["iptv", []]]);
  });
});

describe("legacy stored class without liveTv", () => {
  it("reads back as off and resolves to a home with liveTv off", async () => {
    const { asClass } = await import("../src/tv/store.js");
    const { liveTv: _drop, ...legacy } = json([tile({ id: "l", type: "iptv" })]);
    const r = asClass({ id: "c", name: "c", version: 1, isDefault: false, draft: legacy as any, published: legacy as any, publishedAt: null });
    expect(r.draft.liveTv).toBe("off");
    expect(r.published!.liveTv).toBe("off");
    expect(buildHome("C", r.published!, theme, content()).liveTv).toBe("off");
  });
});
