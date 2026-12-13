import { describe, expect, it } from "vitest";
import { buildTestApp, bearer } from "./helpers.js";
import { MemoryTvStore } from "../src/tv/store.js";
import { registerTvRoutes, seedIfEmpty } from "../src/tv/routes.js";
import type { ClassJson, ThemeJson } from "../src/tv/schema.js";

const theme: ThemeJson = { colors: { primary: "#111111", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "rounded" };
const cls = (themeId: string, extra: Partial<ClassJson> = {}): ClassJson => ({ themeId, showWelcome: true, showClock: true, showWeather: true, showAnnouncements: false, tiles: [], ...extra });
const menu = { id: "m1", name: "Dinner", description: null, category: "food", isActive: true, sortOrder: 0, items: [] };

async function setup(opts: ConstructorParameters<typeof MemoryTvStore>[0] = {}) {
  const store = new MemoryTvStore(opts);
  const { app, tokenFor } = await buildTestApp((a) => { a.decorate("tv", store); registerTvRoutes(a); });
  const h = bearer((await tokenFor("ADMINISTRATOR")).token);
  const t = await store.createTheme("Classic", theme, theme);
  return { app, store, h, t, tokenFor };
}

describe("tv staff routes", () => {
  it("needs content.manage on every staff route", async () => {
    const { app, tokenFor } = await setup();
    const h = bearer((await tokenFor("VIEWER")).token);
    expect((await app.inject({ method: "GET", url: "/api/tv/classes", headers: h })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/tv/themes", headers: h, payload: { name: "x", draft: theme } })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/tv/themes" })).statusCode).toBe(401);
  });

  it("creates, edits and publishes a class", async () => {
    const { app, h, t } = await setup();
    const res = await app.inject({ method: "POST", url: "/api/tv/classes", headers: h, payload: { name: "Guest room", draft: cls(t.id) } });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ name: "Guest room", hasDraft: true, published: null, rooms: 0, warnings: [] });
    const id = res.json().id;
    const put = await app.inject({ method: "PUT", url: `/api/tv/classes/${id}`, headers: h, payload: { version: 1, draft: cls(t.id, { showClock: false }) } });
    expect(put.json().version).toBe(2);
    const pub = await app.inject({ method: "POST", url: `/api/tv/classes/${id}/publish`, headers: h, payload: { version: 2 } });
    expect(pub.statusCode).toBe(200);
    expect(pub.json()).toMatchObject({ hasDraft: false, removed: [], published: cls(t.id, { showClock: false }) });
    const list = (await app.inject({ method: "GET", url: "/api/tv/classes", headers: h })).json();
    expect(list[0].hasDraft).toBe(false);
  });

  it("rejects a class without a real theme", async () => {
    const { app, h } = await setup();
    const res = await app.inject({ method: "POST", url: "/api/tv/classes", headers: h, payload: { name: "X", draft: cls("nope") } });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe("Pick a theme");
  });

  it("rejects a stale version and a duplicate name", async () => {
    const { app, h, t } = await setup();
    const url = `/api/tv/themes/${t.id}`;
    expect((await app.inject({ method: "PUT", url, headers: h, payload: { version: 1, name: "A" } })).statusCode).toBe(200);
    const stale = await app.inject({ method: "PUT", url, headers: h, payload: { version: 1, name: "B" } });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().message).toBe("Someone else changed this — reload");
    const dup = await app.inject({ method: "POST", url: "/api/tv/themes", headers: h, payload: { name: "A", draft: theme } });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().message).toBe("A theme with that name exists");
    expect((await app.inject({ method: "PUT", url: "/api/tv/themes/nope", headers: h, payload: { version: 1 } })).statusCode).toBe(404);
  });

  it("duplicates a class with draft and published", async () => {
    const { app, store, h, t } = await setup();
    const c = await store.createClass("Guest room", cls(t.id), cls(t.id, { showClock: false }));
    const res = await app.inject({ method: "POST", url: `/api/tv/classes/${c.id}/duplicate`, headers: h });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ name: "Guest room copy", isDefault: false, draft: c.draft, published: c.published });
    const again = await app.inject({ method: "POST", url: `/api/tv/classes/${c.id}/duplicate`, headers: h });
    expect(again.json().name).toBe("Guest room copy 2");
  });

  it("discards a draft back to published", async () => {
    const { app, h, t } = await setup();
    const url = `/api/tv/themes/${t.id}`;
    const edited = { ...theme, font: "classic" as const };
    await app.inject({ method: "PUT", url, headers: h, payload: { version: 1, draft: edited } });
    const res = await app.inject({ method: "POST", url: `${url}/discard`, headers: h, payload: { version: 2 } });
    expect(res.json()).toMatchObject({ draft: theme, hasDraft: false });
    const never = await app.inject({ method: "POST", url: "/api/tv/themes", headers: h, payload: { name: "Fresh", draft: theme } });
    expect((await app.inject({ method: "POST", url: `/api/tv/themes/${never.json().id}/discard`, headers: h, payload: { version: 1 } })).statusCode).toBe(409);
  });

  it("refuses to delete the default or an assigned class", async () => {
    const { app, store, h, t } = await setup({ rooms: [{ roomNumber: "101", isActive: true, tvClassId: null }] });
    const a = await store.createClass("A", cls(t.id), cls(t.id)); await store.setDefault(a.id);
    const b = await store.createClass("B", cls(t.id), cls(t.id));
    const c = await store.createClass("C", cls(t.id), cls(t.id));
    await store.setRoomClass(["101"], b.id); await store.setOverride("tv1", c.id);
    const del = (id: string) => app.inject({ method: "DELETE", url: `/api/tv/classes/${id}`, headers: h });
    expect((await del(a.id)).json().message).toBe("This is the default class");
    expect((await del(b.id)).json().message).toBe("1 room uses this class");
    const r = await del(c.id);
    expect(r.statusCode).toBe(409);
    expect(r.json().message).toBe("1 TV uses this class");
    await store.setOverride("tv1", null);
    expect((await del(c.id)).statusCode).toBe(204);
    expect((await del(c.id)).statusCode).toBe(404);
  });

  it("refuses to delete a theme in use", async () => {
    const { app, store, h, t } = await setup();
    await store.createClass("Guest room", cls(t.id));
    const res = await app.inject({ method: "DELETE", url: `/api/tv/themes/${t.id}`, headers: h });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe("This theme is used by Guest room");
    const free = await store.createTheme("Free", theme);
    expect((await app.inject({ method: "DELETE", url: `/api/tv/themes/${free.id}`, headers: h })).statusCode).toBe(204);
  });

  it("drops missing picked items at publish and reports them", async () => {
    const { app, store, h, t } = await setup({ content: { menus: [menu] } });
    const draft = cls(t.id, { tiles: [{ id: "t1", type: "menus", label: "Menus", icon: "menus", items: ["m1", "gone"] }] });
    const c = await store.createClass("A", draft);
    const res = await app.inject({ method: "POST", url: `/api/tv/classes/${c.id}/publish`, headers: h, payload: { version: 1 } });
    expect(res.json().removed).toEqual(["gone"]);
    expect(res.json().published.tiles[0].items).toEqual(["m1"]);
    expect(res.json().hasDraft).toBe(false);
  });

  it("won't publish or default a class whose theme is unpublished", async () => {
    const { app, store, h } = await setup();
    const fresh = await store.createTheme("Fresh", theme);
    const c = await store.createClass("A", cls(fresh.id));
    const pub = await app.inject({ method: "POST", url: `/api/tv/classes/${c.id}/publish`, headers: h, payload: { version: 1 } });
    expect(pub.statusCode).toBe(409);
    expect(pub.json().message).toBe("Publish the theme first");
    const p = await store.createClass("P", cls(fresh.id), cls(fresh.id));
    const def = await app.inject({ method: "PUT", url: `/api/tv/classes/${p.id}/default`, headers: h });
    expect(def.statusCode).toBe(409);
    expect(def.json().message).toBe("Publish the theme first");
  });

  it("pluralises the in-use counts", async () => {
    const { app, store, h, t } = await setup({ rooms: [{ roomNumber: "101", isActive: true, tvClassId: null }, { roomNumber: "102", isActive: true, tvClassId: null }] });
    const b = await store.createClass("B", cls(t.id), cls(t.id));
    const c = await store.createClass("C", cls(t.id), cls(t.id));
    await store.setRoomClass(["101", "102"], b.id); await store.setOverride("tv1", c.id); await store.setOverride("tv2", c.id);
    const del = (id: string) => app.inject({ method: "DELETE", url: `/api/tv/classes/${id}`, headers: h });
    expect((await del(b.id)).json().message).toBe("2 rooms use this class");
    expect((await del(c.id)).json().message).toBe("2 TVs use this class");
  });

  it("keeps a deactivated pick at publish", async () => {
    const { app, store, h, t } = await setup({ content: { menus: [{ ...menu, isActive: false }] } });
    const c = await store.createClass("A", cls(t.id, { tiles: [{ id: "t1", type: "menus", label: "Menus", icon: "menus", items: ["m1"] }] }));
    const res = await app.inject({ method: "POST", url: `/api/tv/classes/${c.id}/publish`, headers: h, payload: { version: 1 } });
    expect(res.json().removed).toEqual([]);
    expect(res.json().published.tiles[0].items).toEqual(["m1"]);
  });

  it("finishes seeding after a partial run", async () => {
    const store = new MemoryTvStore();
    const t = await store.createTheme("Classic", theme, theme);
    await seedIfEmpty(store, { info: () => {} } as never);
    const classes = await store.classes();
    expect(classes).toHaveLength(1);
    expect(classes[0]).toMatchObject({ isDefault: true });
    expect(classes[0].published?.themeId).toBe(t.id);
    expect(await store.themes()).toHaveLength(1);
  });

  it("warns about tiles with nothing to show and counts rooms", async () => {
    const { app, store, h, t } = await setup({ rooms: [{ roomNumber: "1", isActive: true, tvClassId: null }, { roomNumber: "2", isActive: false, tvClassId: null }] });
    const c = await store.createClass("A", cls(t.id, { tiles: [{ id: "t1", type: "events", label: "Events", icon: "events", items: "all" }] }), cls(t.id));
    await store.setDefault(c.id);
    const [out] = (await app.inject({ method: "GET", url: "/api/tv/classes", headers: h })).json();
    expect(out.warnings).toEqual(['Tile "Events" has nothing to show']);
    expect(out.rooms).toBe(1);
    expect((await app.inject({ method: "GET", url: "/api/tv/themes", headers: h })).json()[0].classes).toBe(1);
  });

  it("won't make an unpublished class the default", async () => {
    const { app, store, h, t } = await setup();
    const draft = await store.createClass("D", cls(t.id));
    const res = await app.inject({ method: "PUT", url: `/api/tv/classes/${draft.id}/default`, headers: h });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe("Publish this class before making it the default");
    const ok = await store.createClass("P", cls(t.id), cls(t.id));
    expect((await app.inject({ method: "PUT", url: `/api/tv/classes/${ok.id}/default`, headers: h })).statusCode).toBe(204);
    expect((await store.cls(ok.id))!.isDefault).toBe(true);
  });

  it("seeds Classic and Guest room once", async () => {
    const store = new MemoryTvStore();
    const log = { info: () => {} } as never;
    await seedIfEmpty(store, log); await seedIfEmpty(store, log);
    const classes = await store.classes();
    expect(classes).toHaveLength(1);
    expect(classes[0]).toMatchObject({ name: "Guest room", isDefault: true });
    expect(classes[0].published).toEqual(classes[0].draft);
    const themes = await store.themes();
    expect(themes.map((x) => x.name)).toEqual(["Classic"]);
    expect(classes[0].draft.themeId).toBe(themes[0].id);
  });

  it("seeds the Wi-Fi tile with the portal network name, else HotelGuest", async () => {
    const log = { info: () => {} } as never;
    const wifi = async (networkName?: string) => {
      const store = new MemoryTvStore();
      await seedIfEmpty(store, log, networkName);
      return (await store.classes())[0].published!.tiles.find((x) => x.type === "wifi")?.wifi;
    };
    expect(await wifi("Grand-Guest")).toEqual({ networkName: "Grand-Guest" });
    expect(await wifi("")).toEqual({ networkName: "HotelGuest" });
    expect(await wifi()).toEqual({ networkName: "HotelGuest" });
  });
});

it("keeps the scene schedule in preview until the theme is published", async () => {
  const { app, store, h, t } = await setup();
  const c = await store.createClass("Guest", cls(t.id), cls(t.id));
  await app.inject({ method: "PUT", url: `/api/tv/classes/${c.id}/default`, headers: h });
  const url = `/api/tv/themes/${t.id}`;
  const draft = { ...theme, scene:"auto", dayStart:7, duskStart:21, idleSeconds:120, idleClock:true, motion:true };
  const edited = await app.inject({method:"PUT", url, headers:h, payload:{version:t.version, draft}});
  expect(edited.statusCode).toBe(200);
  const read = async (url:string) => (await app.inject({method:"GET",url,headers:h})).json().theme;
  expect(await read(`/api/tv/preview?class=${c.id}`)).toEqual(draft);
  expect(await read("/api/tv/home?room=201")).toEqual(theme);
  const published = await app.inject({method:"POST",url:url+"/publish",headers:h,payload:{version:edited.json().version}});
  expect(published.statusCode).toBe(200);
  expect(await read("/api/tv/home?room=201")).toEqual(draft);
});
