import type { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { registerFleet } from "../src/fleet/routes.js";
import { effectiveRights, registerSite } from "../src/fleet/site.js";
import { registerUserRoutes } from "../src/user-routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const all = ["site.devices.view", "site.guests.view", "site.wifi.bandwidth", "site.wifi.codes",
  "site.network.allowlist", "site.content.tv", "site.content.cast", "site.content.portal"];
const staff = (hotels: string[], rights: string[]) => ({ role: "SITE_STAFF", siteAccess: { hotels, rights } });
const add = (payload: object) => ({ username: "desk", displayName: "Desk", password: "test-pass-123", ...payload });

// Only what the site routes call. findMany honours the id filter so a missing filter would leak.
function fakeDb() {
  const hotels = [
    { id: "syd-1", name: "Sydney", region: "NSW", received: new Date(), captured: null, issues: false, keyHash: "k",
      staffRights: ["site.devices.view", "site.wifi.codes"],
      inventory: { rooms: [{ number: "101" }], devices: [{ kind: "tv" }], controls: [], configuration: { secret: 1 }, alerts: [1] } },
    { id: "mel-1", name: "Melbourne", region: "VIC", received: new Date(), captured: null, issues: false, keyHash: "k",
      staffRights: all, inventory: null },
    { id: "per-1", name: "Perth", region: "WA", received: null, captured: null, issues: false, keyHash: "k",
      staffRights: ["site.wifi.codes"], inventory: null },
  ];
  const pick = (h: Record<string, unknown>, select: Record<string, boolean>) =>
    Object.fromEntries(Object.keys(select).map((k) => [k, h[k]]));
  return {
    fleetHotel: {
      findMany: async ({ where, select }: { where: { id: { in: string[] } }; select: Record<string, boolean> }) =>
        hotels.filter((h) => where.id.in.includes(h.id)).map((h) => pick(h, select)),
      findUnique: async ({ where, select }: { where: { id: string }; select: Record<string, boolean> }) => {
        const h = hotels.find((x) => x.id === where.id);
        return h ? pick(h, select) : null;
      },
    },
  } as unknown as PrismaClient;
}

it("gives site staff hotels and rights only on the hub, always explicitly", async () => {
  const { app, tokenFor } = await buildTestApp((a) => registerUserRoutes(a, { fleet: true }));
  try {
    const headers = bearer((await tokenFor("ADMINISTRATOR")).token);
    const post = (payload: object) => app.inject({ method: "POST", url: "/api/users", headers, payload: add(payload) });
    for (const bad of [
      { role: "SITE_STAFF" },
      staff([], ["site.devices.view"]),
      staff(["Not An Id"], []),
      staff(["syd-1", "syd-1"], []),
      staff(["syd-1"], ["site.everything"]),
      { ...staff(["syd-1"], []), fleetAccess: { mode: "all" } },
      { role: "VIEWER", fleetAccess: { mode: "all" }, siteAccess: { hotels: ["syd-1"], rights: [] } },
    ]) expect((await post(bad)).statusCode, JSON.stringify(bad)).toBe(400);
    const created = await post(staff(["syd-1", "mel-1"], ["site.devices.view"]));
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ role: "SITE_STAFF", fleetHotels: ["syd-1", "mel-1"], siteRights: ["site.devices.view"] });
    const url = "/api/users/" + created.json().id;
    const patch = (payload: object) => app.inject({ method: "PATCH", url, headers, payload });
    // A status change keeps the hotels; a role change needs a fresh choice and clears the old one.
    expect((await patch({ active: false })).json()).toMatchObject({ fleetHotels: ["syd-1", "mel-1"] });
    expect((await patch({ role: "VIEWER" })).statusCode).toBe(400);
    const viewer = (await patch({ role: "VIEWER", fleetAccess: { mode: "all" } })).json();
    expect(viewer.fleetHotels).toBeUndefined();
    expect((await patch(staff(["per-1"], all))).json()).toMatchObject({ fleetHotels: ["per-1"], siteRights: all });
  } finally { await app.close(); }
});

it("keeps site staff off hotel consoles", async () => {
  const { app, tokenFor } = await buildTestApp((a) => registerUserRoutes(a));
  try {
    const headers = bearer((await tokenFor("ADMINISTRATOR")).token);
    const res = await app.inject({ method: "POST", url: "/api/users", headers, payload: add(staff(["syd-1"], [])) });
    expect(res.statusCode).toBe(400);
    const bare = await app.inject({ method: "POST", url: "/api/users", headers, payload: add({ role: "SITE_STAFF" }) });
    expect(bare.statusCode).toBe(400);
  } finally { await app.close(); }
});

it("shows site staff only their own hotels, with the rights both sides allow", async () => {
  const db = fakeDb();
  const { app, tokenFor, store } = await buildTestApp((a) => {
    registerUserRoutes(a, { fleet: true });
    registerFleet(a, db);
    registerSite(a, db);
  });
  try {
    const me = await tokenFor("SITE_STAFF");
    await store.update(me.user.id, { fleetHotels: ["syd-1", "per-1"], siteRights: ["site.devices.view", "site.content.tv"] });
    const headers = bearer(me.token);
    const get = (url: string) => app.inject({ url, headers });

    const list = (await get("/api/site/hotels")).json();
    expect(list.map((h: { id: string }) => h.id)).toEqual(["syd-1", "per-1"]);
    expect(list[0]).toMatchObject({ status: "healthy", rights: ["site.devices.view"] });
    expect(list[0].keyHash).toBeUndefined();
    expect(list[0].staffRights).toBeUndefined();
    expect(list[1]).toMatchObject({ status: "waiting", rights: [] });

    const detail = await get("/api/site/hotels/syd-1");
    expect(detail.statusCode).toBe(200);
    expect(detail.json().inventory).toEqual({ rooms: [{ number: "101" }], devices: [{ kind: "tv" }], controls: [] });
    // Another hotel looks the same as one that doesn't exist.
    expect((await get("/api/site/hotels/mel-1")).statusCode).toBe(404);
    expect((await get("/api/site/hotels/nope-1")).statusCode).toBe(404);
    expect((await get("/api/site/hotels/..%2Fmel-1")).statusCode).toBe(404);
    // Perth doesn't allow device viewing, so this account can't see them there.
    expect((await get("/api/site/hotels/per-1")).statusCode).toBe(403);

    // Fleet-wide routes stay closed.
    for (const url of [
      "/api/fleet/hotels", "/api/fleet/hotels/syd-1", "/api/fleet/hotel-names", "/api/users",
      "/api/fleet/guest-history", "/api/fleet/journeys", "/api/fleet/journeys/syd-1", "/api/fleet/quality",
      "/api/fleet/hotels/portfolio/tree", "/api/fleet/hotels/portfolio/resources", "/api/fleet/hotels/portfolio/security",
      "/api/fleet/hotels/portfolio/licenses", "/api/fleet/hotels/syd-1/access",
    ])
      expect((await get(url)).statusCode, url).toBe(403);
    // Other roles can't use the site routes.
    for (const role of ["ADMINISTRATOR", "VIEWER"] as const)
      expect((await app.inject({ url: "/api/site/hotels", headers: bearer((await tokenFor(role)).token) })).statusCode).toBe(403);
  } finally { await app.close(); }
});

it("keeps rights in a fixed order and only where both sides agree", () => {
  expect(effectiveRights({ siteRights: ["site.content.tv", "site.devices.view", "bogus"] },
    { staffRights: ["site.devices.view", "site.content.tv", "bogus"] })).toEqual(["site.devices.view", "site.content.tv"]);
  expect(effectiveRights({ siteRights: all }, { staffRights: [] })).toEqual([]);
});
