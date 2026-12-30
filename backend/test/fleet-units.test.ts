import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, expect, it } from "vitest";
import { visibility } from "../src/fleet/access.js";
import { registerFleet } from "../src/fleet/routes.js";
import { eligible } from "../src/fleet/support.js";
import { registerUserRoutes } from "../src/user-routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL;
const root = "/api/fleet/hotels", units = root + "/portfolio/units";
type Unit = { id: string; parentId: string | null; name: string; kind: string; accounts?: number };

it("limits an account to parts of the organisation, and refuses an empty choice", async () => {
  const { app, tokenFor } = await buildTestApp((a) => registerUserRoutes(a, { fleet: true }));
  const headers = bearer((await tokenFor("ADMINISTRATOR")).token);
  const add = (fleetAccess: object, username = "regional") => app.inject({ method: "POST", url: "/api/users", headers,
    payload: { username, displayName: "Regional", password: "test-pass-123", role: "VIEWER", fleetAccess } });
  for (const bad of [{ mode: "units", units: [] }, { mode: "units", units: ["a", "a"] }, { mode: "units", units: ["a"], brands: ["B"] }])
    expect((await add(bad)).statusCode).toBe(400);
  const made = await add({ mode: "units", units: ["a", "b"] });
  expect(made.json()).toMatchObject({ fleetUnits: ["a", "b"], fleetBrands: [] });
  const back = await app.inject({ method: "PATCH", url: "/api/users/" + made.json().id, headers, payload: { role: "VIEWER", fleetAccess: { mode: "all" } } });
  expect(back.json().fleetUnits).toEqual([]);
  await app.close();
});

const db = url ? new PrismaClient({ datasourceUrl: url }) : null!;
type Hub = Awaited<ReturnType<typeof hub>>;
async function hub() {
  const ctx = await buildTestApp((a) => { registerUserRoutes(a, { fleet: true }); registerFleet(a, db); });
  const admin = bearer((await ctx.tokenFor("ADMINISTRATOR")).token);
  const tech = await ctx.tokenFor("IT_TECHNICIAN");
  const post = (path: string, payload: object, headers = admin) => ctx.app.inject({ method: "POST", url: path, headers, payload });
  const get = (path: string, headers = bearer(tech.token)) => ctx.app.inject({ url: root + path, headers });
  const tag = randomUUID().slice(0, 8);
  const unit = async (name: string, kind: string, parentId: string | null = null) => {
    const r = await post(units, { name: name + " " + tag, kind, parentId });
    expect(r.statusCode, r.body).toBe(201);
    return r.json() as Unit;
  };
  const hotel = async (id: string, unitId: string) => {
    const r = await post(root, { id: tag + "-" + id, name: id, unitId });
    expect(r.statusCode, r.body).toBe(201);
    return tag + "-" + id;
  };
  const limit = async (ids: string[]) => expect((await ctx.app.inject({ method: "PATCH", url: "/api/users/" + tech.user.id, headers: admin,
    payload: { role: "IT_TECHNICIAN", fleetAccess: { mode: "units", units: ids } } })).statusCode).toBe(200);
  const seen = async (query = "") => (await get("?q=" + tag + query)).json().rows.map((r: { id: string }) => r.id.slice(9)).sort();
  return { ...ctx, admin, tech, post, get, unit, hotel, limit, seen, tag };
}
let h: Hub;
beforeAll(async () => { if (url) { expect(new URL(url).pathname).toBe("/fleet_scope_test"); h = await hub(); } });
afterAll(async () => {
  if (!url) return;
  await db.fleetHotel.deleteMany({ where: { id: { startsWith: h.tag } } });
  // Children first: a unit with units inside cannot be deleted.
  for (let n = 1; n;) n = (await db.$executeRaw`DELETE FROM "FleetUnit" u WHERE name LIKE ${"%" + h.tag} AND NOT EXISTS (SELECT 1 FROM "FleetUnit" c WHERE c."parentId"=u.id)`);
  await h.app.close();
  await db.$disconnect();
});

it.skipIf(!url)("nests regions, clients and brands, and limits people to any part", async () => {
  const apac = await h.unit("APAC", "REGION"), australia = await h.unit("Australia", "REGION", apac.id), emea = await h.unit("EMEA", "REGION");
  const client = await h.unit("Client", "CLIENT", australia.id), brand = await h.unit("Brand", "BRAND", client.id), other = await h.unit("Client", "CLIENT", emea.id);
  const sydney = await h.hotel("sydney", brand.id), perth = await h.hotel("perth", client.id), dubai = await h.hotel("dubai", other.id);
  // The labels other pages use come from the nearest unit of each kind.
  expect(await db.fleetHotel.findUnique({ where: { id: sydney } })).toMatchObject({
    region: australia.name, siteGroup: client.name, brand: brand.name, units: [apac.id, australia.id, client.id, brand.id] });
  expect(await db.fleetHotel.findUnique({ where: { id: perth } })).toMatchObject({ brand: null, siteGroup: client.name });

  await h.limit([apac.id]);
  expect(await h.seen()).toEqual(["perth", "sydney"]);
  expect(await h.seen("&unit=" + brand.id)).toEqual(["sydney"]);
  // A filter narrows the limit. It never replaces it.
  expect(await h.seen("&unit=" + emea.id)).toEqual([]);
  expect((await h.get("/" + dubai)).statusCode).toBe(404);
  expect((await h.get("/portfolio/rooms?site=" + dubai)).statusCode).toBe(404);
  expect((await h.get("/portfolio/resources?kind=servers&q=" + h.tag)).json().rows.map((r: { id: string }) => r.id).sort()).toEqual([perth, sydney]);
  expect((await h.app.inject({ url: "/api/fleet/quality?q=" + h.tag, headers: bearer(h.tech.token) })).json().total).toBe(2);
  const tree = (await h.get("/portfolio/tree")).json();
  const names = tree.units.map((u: Unit) => u.name);
  expect(names).toEqual(expect.arrayContaining([apac.name, australia.name, brand.name]));
  expect(names).not.toContain(emea.name);
  expect(tree.units.every((u: Unit) => u.accounts === undefined)).toBe(true);
  // Support access follows the same limit.
  const person = await h.store.findById(h.tech.user.id);
  expect(eligible(person, (await db.fleetHotel.findUnique({ where: { id: sydney } }))!, 443)).toBe(true);
  expect(eligible(person, (await db.fleetHotel.findUnique({ where: { id: dubai } }))!, 443)).toBe(false);

  await h.limit([brand.id, emea.id]);
  expect(await h.seen()).toEqual(["dubai", "sydney"]);
  // The path to a part is named, so it can be found. What is beside it is not.
  const part = (await h.get("/portfolio/tree")).json().units.map((u: Unit) => u.id);
  expect(part).toEqual(expect.arrayContaining([apac.id, australia.id, client.id, brand.id, emea.id, other.id]));
});

it.skipIf(!url)("moves and renames parts, and access follows", async () => {
  const north = await h.unit("North", "REGION"), south = await h.unit("South", "REGION"), group = await h.unit("Resorts", "GROUP", north.id), inner = await h.unit("Lake", "BRAND", group.id);
  const id = await h.hotel("lake", inner.id);
  await h.limit([south.id]);
  expect(await h.seen()).toEqual([]);
  const change = (u: Unit, body: object) => h.post(units + "/" + u.id, body);
  expect((await change(group, { parentId: south.id })).statusCode).toBe(200);
  expect(await h.seen()).toEqual(["lake"]);
  expect(await db.fleetHotel.findUnique({ where: { id } })).toMatchObject({ region: south.name, units: [south.id, group.id, inner.id] });
  expect((await change(south, { name: "Southern " + h.tag })).statusCode).toBe(200);
  expect(await db.fleetHotel.findUnique({ where: { id } })).toMatchObject({ region: "Southern " + h.tag });
  // No loops, no move into itself, no missing place, nothing empty.
  for (const [u, body, code] of [[south, { parentId: inner.id }, 400], [group, { parentId: group.id }, 400], [group, { parentId: "missing" }, 400], [group, {}, 400], [group, { name: " " }, 400], [group, { kind: "PLANET" }, 400]] as const)
    expect((await change(u, body)).statusCode, JSON.stringify(body)).toBe(code);
  expect((await h.post(units + "/missing", { name: "x" })).statusCode).toBe(404);
  expect((await h.post(root + "/portfolio/move", { hotels: [id], unitId: north.id })).json()).toEqual({ moved: 1 });
  expect(await h.seen()).toEqual([]);
  for (const body of [{ hotels: [], unitId: north.id }, { hotels: [id], unitId: "missing" }]) expect((await h.post(root + "/portfolio/move", body)).statusCode).toBe(400);
});

it.skipIf(!url)("refuses two of the same name side by side, and deep nesting", async () => {
  const top = await h.unit("Top", "REGION");
  expect((await h.post(units, { name: " top   " + h.tag, kind: "REGION", parentId: null })).statusCode).toBe(409);
  let at = await h.unit("Top", "GROUP", top.id);
  for (let i = 3; i <= 8; i++) at = await h.unit("L" + i, "GROUP", at.id);
  expect((await h.post(units, { name: "L9 " + h.tag, kind: "GROUP", parentId: at.id })).statusCode).toBe(400);
  // Moving a tall part counts its own depth too.
  const tall = await h.unit("Tall", "GROUP");
  await h.unit("Taller", "GROUP", tall.id);
  const seventh = (await db.fleetUnit.findUnique({ where: { id: at.id } }))!.parentId!;
  expect((await h.post(units + "/" + tall.id, { parentId: seventh })).statusCode).toBe(400);
});

it.skipIf(!url)("deletes only an empty part that no account depends on", async () => {
  const region = await h.unit("Delete", "REGION"), child = await h.unit("Child", "BRAND", region.id);
  const id = await h.hotel("delete", child.id);
  const remove = (u: Unit) => h.post(units + "/" + u.id + "/delete", {});
  expect((await remove(region)).statusCode).toBe(409);
  expect((await remove(child)).statusCode).toBe(409);
  await h.post(root + "/portfolio/move", { hotels: [id], unitId: region.id });
  await h.limit([child.id]);
  // Deleting it would leave this account with an empty limit.
  const used = await remove(child);
  expect(used.statusCode).toBe(409);
  expect(used.json().message).toMatch(/1 account/);
  const mine = (await h.get("/portfolio/tree", h.admin)).json().units.find((u: Unit) => u.id === child.id);
  expect(mine.accounts).toBe(1);
  await h.limit([region.id]);
  // Even disabled rules must be moved or deleted explicitly.
  const rule = await db.fleetAlertRule.create({ data: {
    name: "Disabled rule", enabled: false, unitId: child.id, topics: ["tv"],
    urgentOnly: false, channel: "chat", target: "unused", since: new Date(),
    nextAt: new Date(), updatedBy: "test",
  } });
  try {
    expect((await remove(child)).statusCode).toBe(409);
    expect(await db.fleetAlertRule.count({ where: { id: rule.id } })).toBe(1);
  } finally {
    await db.fleetAlertRule.deleteMany({ where: { id: rule.id } });
  }
  expect((await remove(child)).statusCode).toBe(200);
  expect((await remove(child)).statusCode).toBe(404);
});

it.skipIf(!url)("lets only administrators change the organisation", async () => {
  const one = await h.unit("Guarded", "REGION"), id = await h.hotel("guarded", one.id);
  const viewer = bearer((await h.tokenFor("VIEWER")).token);
  for (const headers of [viewer, bearer(h.tech.token)])
    for (const [path, body] of [[units, { name: "x", kind: "REGION", parentId: null }], [units + "/" + one.id, { name: "x" }], [units + "/" + one.id + "/delete", {}], [root + "/portfolio/move", { hotels: [id], unitId: one.id }]] as const)
      expect((await h.post(path, body, headers)).statusCode).toBe(403);
});

it.skipIf(!url)("keeps the older text placement working by finding or adding its units", async () => {
  const r = await h.post(root, { id: h.tag + "-old", name: "old", region: "Old " + h.tag, siteGroup: "Chain " + h.tag, brand: "Inn " + h.tag });
  expect(r.statusCode).toBe(201);
  const row = (await db.fleetHotel.findUnique({ where: { id: h.tag + "-old" } }))!;
  expect(row.units).toHaveLength(3);
  await h.post(root + "/" + row.id + "/brand", { brand: "Lodge " + h.tag });
  const next = (await db.fleetHotel.findUnique({ where: { id: row.id } }))!;
  expect(next).toMatchObject({ region: "Old " + h.tag, siteGroup: "Chain " + h.tag, brand: "Lodge " + h.tag });
  expect(next.units.slice(0, 2)).toEqual(row.units.slice(0, 2));
  expect((await h.post(root, { id: h.tag + "-both", name: "both", region: "A", unitId: row.unitId })).statusCode).toBe(400);
});

it("treats a limit to a missing part as no hotels, never as all", () => {
  const user = { role: "VIEWER", fleetGroups: [], fleetSites: [], fleetBrands: [], fleetRegions: [], fleetUnits: ["gone"] } as never;
  expect(visibility(user).restricted).toBe(true);
  expect(visibility(user).where).toMatchObject({ units: { hasSome: ["gone"] } });
});
