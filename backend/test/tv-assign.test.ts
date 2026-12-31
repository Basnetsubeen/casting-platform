import { describe, expect, it } from "vitest";
import { buildTestApp, bearer } from "./helpers.js";
import { MemoryTvStore, type RoomAssign } from "../src/tv/store.js";
import { registerTvRoutes, selectRooms } from "../src/tv/routes.js";
import type { ClassJson, ThemeJson } from "../src/tv/schema.js";

const theme: ThemeJson = { colors: { primary: "#111111", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "rounded" };
const cls = (themeId: string, label = "Cast"): ClassJson => ({ themeId, showWelcome: true, showClock: true, showWeather: true, showAnnouncements: false, tiles: [{ id: "t1", type: "cast", label, icon: "cast", items: "all" }] as any });
const rooms = (nums: string[]): RoomAssign[] => nums.map((roomNumber) => ({ roomNumber, isActive: true, tvClassId: null }));

async function setup(roomNums = ["101", "102"]) {
  const store = new MemoryTvStore({ rooms: rooms(roomNums) });
  const { app, tokenFor } = await buildTestApp((a) => { a.decorate("tv", store); registerTvRoutes(a); });
  const h = bearer((await tokenFor("ADMINISTRATOR")).token);
  const t = await store.createTheme("Classic", theme, theme);
  return { app, store, h, t, tokenFor };
}
const home = (app: any, q = "") => app.inject({ method: "GET", url: `/api/tv/home${q}` });

describe("tv assignments, home and preview", () => {
  it("copies a class and resets only unchanged TV overrides as a unit", async () => {
    const { app, store, h, t } = await setup();
    const c = await store.createClass("Suite", cls(t.id), cls(t.id));
    await store.setOverride("tv102", c.id);
    const copy = (tvClassId: string, roomNumbers = ["102"]) => app.inject({
      method: "PUT", url: "/api/tv/assignments/rooms", headers: h,
      payload: { select: { roomNumbers }, tvClassId: c.id, clearOverrides: [{ deviceId: "tv102", tvClassId }] },
    });
    expect((await copy("stale")).statusCode).toBe(409);
    expect((await copy(c.id, ["102", "removed"])).statusCode).toBe(409);
    expect((await store.rooms())[1].tvClassId).toBeNull();
    expect(await store.overrides()).toHaveLength(1);
    expect((await copy(c.id)).statusCode).toBe(200);
    expect((await store.rooms())[1].tvClassId).toBe(c.id);
    expect(await store.overrides()).toEqual([]);
    await app.close();
  });
  it("serves the room's published class without auth", async () => {
    const { app, store, t } = await setup();
    const d = await store.createClass("Default", cls(t.id, "Default"), cls(t.id, "Default")); await store.setDefault(d.id);
    const c = await store.createClass("Suite", cls(t.id, "Suite"), cls(t.id, "Suite"));
    await store.setRoomClass(["101"], c.id);
    const res = await home(app, "?room=101");
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json()).toMatchObject({ className: "Suite", theme });
    expect((await home(app, "?room=102")).json().className).toBe("Default");
  });

  it("an override beats the room", async () => {
    const { app, store, t } = await setup();
    const a = await store.createClass("A", cls(t.id), cls(t.id)); const b = await store.createClass("B", cls(t.id), cls(t.id));
    await store.setRoomClass(["101"], a.id); await store.setOverride("tv1", b.id);
    expect((await home(app, "?room=101&tv=tv1")).json().className).toBe("B");
  });

  it("returns 503 before anything is published", async () => {
    const { app, store, t } = await setup();
    await store.createClass("Draft", cls(t.id));
    const res = await home(app);
    expect(res.statusCode).toBe(503);
    expect(res.json().message).toBe("TV home not set up");
  });

  it("never exposes drafts on the public route", async () => {
    const { app, store, h, t } = await setup();
    const c = await store.createClass("D", cls(t.id, "Old"), cls(t.id, "Old")); await store.setDefault(c.id);
    await app.inject({ method: "PUT", url: `/api/tv/classes/${c.id}`, headers: h, payload: { version: 1, draft: cls(t.id, "New") } });
    expect((await home(app)).json().tiles[0].label).toBe("Old");
  });

  it("preview shows the draft and flags a theme draft", async () => {
    const { app, store, h, t } = await setup();
    const c = await store.createClass("D", cls(t.id, "Old"), cls(t.id, "Old"));
    await app.inject({ method: "PUT", url: `/api/tv/classes/${c.id}`, headers: h, payload: { version: 1, draft: cls(t.id, "New") } });
    let res = await app.inject({ method: "GET", url: `/api/tv/preview?class=${c.id}`, headers: h });
    expect(res.json()).toMatchObject({ tiles: [{ label: "New" }], themeHasDraft: false });
    await app.inject({ method: "PUT", url: `/api/tv/themes/${t.id}`, headers: h, payload: { version: 1, draft: { ...theme, font: "classic" } } });
    res = await app.inject({ method: "GET", url: `/api/tv/preview?class=${c.id}`, headers: h });
    expect(res.json()).toMatchObject({ themeHasDraft: true, theme: { font: "classic" } });
    expect((await app.inject({ method: "GET", url: "/api/tv/preview?class=nope", headers: h })).statusCode).toBe(404);
  });

  it("preview needs content.manage", async () => {
    const { app, tokenFor } = await setup();
    const h = bearer((await tokenFor("VIEWER")).token);
    expect((await app.inject({ method: "GET", url: "/api/tv/preview?class=x", headers: h })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/tv/assignments" })).statusCode).toBe(401);
  });

  it("range ignores non-digit rooms", () => {
    expect(selectRooms(rooms(["0101", "102", "451", "PH1"]), { from: 101, to: 450 })).toEqual(["0101", "102"]);
  });

  it("prefix matches the start as text", () => {
    const r = rooms(["0101", "102", "PH1"]);
    expect(selectRooms(r, { prefix: "PH" })).toEqual(["PH1"]);
    expect(selectRooms(r, { prefix: "1" })).toEqual(["102"]);
    expect(selectRooms(r, { roomNumbers: ["102", "999"] })).toEqual(["102"]);
  });

  it("bulk-assigns and resets to default with null", async () => {
    const { app, store, h, t } = await setup(["101", "102", "201"]);
    const c = await store.createClass("S", cls(t.id), cls(t.id));
    const put = (body: unknown) => app.inject({ method: "PUT", url: "/api/tv/assignments/rooms", headers: h, payload: body as any });
    let res = await put({ select: { from: 100, to: 199 }, tvClassId: c.id });
    expect(res.json()).toEqual({ updated: 2 });
    const list = (await app.inject({ method: "GET", url: "/api/tv/assignments", headers: h })).json();
    expect(list.rooms.map((r: any) => r.tvClassId)).toEqual([c.id, c.id, null]);
    expect((await put({ select: { prefix: "1" }, tvClassId: null })).json()).toEqual({ updated: 2 });
    expect((await put({ select: { prefix: "1" }, tvClassId: "nope" })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/api/tv/assignments/tvs/tv1", headers: h, payload: { tvClassId: c.id } })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/api/tv/assignments", headers: h })).json().overrides).toEqual([{ deviceId: "tv1", tvClassId: c.id }]);
  });

  it("rejects a bad device id", async () => {
    const { app, h } = await setup();
    expect((await app.inject({ method: "PUT", url: "/api/tv/assignments/tvs/..%2Fx", headers: h, payload: { tvClassId: null } })).statusCode).toBe(400);
    const res = await home(app, "?tv=../x");
    expect(res.statusCode).toBe(503);
  });

  it("ignores a bad tv or long room and falls back", async () => {
    const { app, store, t } = await setup();
    const d = await store.createClass("Default", cls(t.id), cls(t.id)); await store.setDefault(d.id);
    for (const q of ["?tv=../x", `?room=${"1".repeat(65)}`]) {
      const res = await home(app, q);
      expect(res.statusCode).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.json().className).toBe("Default");
    }
  });

  it("rejects ambiguous room selections", async () => {
    const { app, h } = await setup();
    for (const select of [{ roomNumbers: ["101"], prefix: "1" }, { from: 1, to: 2, prefix: "1" }]) {
      const res = await app.inject({ method: "PUT", url: "/api/tv/assignments/rooms", headers: h, payload: { select, tvClassId: null } });
      expect(res.statusCode).toBe(400);
    }
  });

  it("home serves the theme's published value, not its draft", async () => {
    const { app, store, h, t } = await setup();
    const c = await store.createClass("D", cls(t.id), cls(t.id)); await store.setDefault(c.id);
    await app.inject({ method: "PUT", url: `/api/tv/themes/${t.id}`, headers: h, payload: { version: 1, draft: { ...theme, font: "classic" } } });
    expect((await home(app)).json().theme.font).toBe("modern");
  });

  it("null removes a TV override", async () => {
    const { app, store, h, t } = await setup();
    const c = await store.createClass("S", cls(t.id), cls(t.id));
    const put = (tvClassId: string | null) => app.inject({ method: "PUT", url: "/api/tv/assignments/tvs/tv1", headers: h, payload: { tvClassId } });
    await put(c.id); await put(null);
    expect((await app.inject({ method: "GET", url: "/api/tv/assignments", headers: h })).json().overrides).toEqual([]);
  });
});
