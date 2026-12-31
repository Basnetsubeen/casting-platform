import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { registerAudit } from "../src/audit.js";
import { visibility } from "../src/fleet/access.js";
import { registerFleet } from "../src/fleet/routes.js";
import { registerUserRoutes } from "../src/user-routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const users = "/api/users";
const hotels = "/api/fleet/hotels";
const options = "/api/fleet/access-options";
const scope = (brands: string[], regions: string[]) => ({ mode: "limited", brands, regions });
const role = "VIEWER";

it("requires explicit viewer access, rejects empty grants and preserves grants across status changes", async () => {
  const { app, tokenFor, store } = await buildTestApp(a => {
    registerAudit(a);
    registerUserRoutes(a, { fleet: true });
  });
  try {
    const headers = bearer((await tokenFor("ADMINISTRATOR")).token);
    const add = (fleetAccess?: object) => app.inject({ method: "POST", url: users, headers,
      payload: { username: "regional", displayName: "Regional", password: "test-pass-123", role, fleetAccess } });
    for (const invalid of [undefined, scope([], []), scope([" "], []), scope([], ["East", "East"]),
      scope([], ["x".repeat(65)]), { mode: "all", brands: ["Only"] }])
      expect((await add(invalid)).statusCode).toBe(400);
    const added = await add(scope(["A", "B"], ["East"]));
    expect(added.statusCode).toBe(201);
    const url = users + "/" + added.json().id;
    const patch = (payload: object) => app.inject({ method: "PATCH", url, headers, payload });
    expect((await patch({ active: false })).json()).toMatchObject({ active: false, fleetBrands: ["A", "B"], fleetRegions: ["East"] });
    expect((await patch({ role })).statusCode).toBe(400);
    expect((await patch({ role: "ADMINISTRATOR", fleetAccess: scope(["A"], []) })).statusCode).toBe(400);
    expect((await patch({ role, fleetAccess: { mode: "all" } })).json()).toMatchObject({ fleetBrands: [], fleetRegions: [] });
    expect(await store.listAudit(20)).toContainEqual(expect.objectContaining({ method: "PATCH", target: url, status: 200 }));
  } finally { await app.close(); }
});

it("keeps viewer grants out of the standalone property API", async () => {
  const { app, tokenFor } = await buildTestApp(a => registerUserRoutes(a));
  try {
    const headers = bearer((await tokenFor("ADMINISTRATOR")).token);
    const res = await app.inject({ method: "POST", url: users, headers,
      payload: { username: "local", displayName: "Local", password: "test-pass-123", role, fleetAccess: scope(["A"], []) } });
    expect(res.statusCode).toBe(400);
  } finally { await app.close(); }
});

const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("limits totals, brands, search, recovery counts and detail on each authenticated read", async () => {
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_scope_test");
  const db = new PrismaClient({ datasourceUrl: url });
  const { app, tokenFor } = await buildTestApp(a => {
    registerUserRoutes(a, { fleet: true });
    registerFleet(a, db);
  });
  const prefix = randomUUID();
  const brand = "Côte %_ " + prefix;
  const east = "East " + prefix;
  const west = "West " + prefix;
  const ids = [0,1,2,3,4].map(i => prefix + "-" + i);
  try {
    const admin = bearer((await tokenFor("ADMINISTRATOR")).token);
    const viewer = await tokenFor("VIEWER");
    const headers = bearer(viewer.token);
    const assign = async (brands: string[], regions: string[]) => {
      const reply = await app.inject({ method: "PATCH", url: users + "/" + viewer.user.id, headers: admin,
        payload: { role, fleetAccess: scope(brands, regions) } });
      expect(reply.statusCode).toBe(200);
    };
    await db.fleetHotel.createMany({ data: ids.map((id, i) => ({
      id, name: "Hotel " + i, brand: [brand, brand, "Other", null, prefix][i], region: i === 1 ? west : east,
      healthSimulated:i!==0, serviceChecks:i===0?[]:["feeds:down"], healthReport: i===0 ? {} : {simulated:true,services:[{id:"feeds",state:"down"}]},
      healthScore: i === 0 ? 93 : 22, flagged: i === 0 ? [] : ["feeds"],
      forecastKeys: i === 0 ? [] : ["feeds"], rooms: 100, keyHash: randomUUID(), received: new Date(), recoveryStatus: i === 0 ? "verified" : "incident",
      inventory: { rooms: [], controls: [], devices: [], configuration: { private: true } },
    })) });
    // Verify both SQL aggregates and Prisma reads under the same underlying tenant scope.
    for (const permitted of [[ids[0]], []]) {
      const user = { ...viewer.user, role: "SITE_STAFF" as const, fleetHotels: permitted };
      for (const site of [undefined, ids[1]]) {
        const scope = visibility(user, {site});
        const expected = site ? [] : permitted;
        expect(scope.restricted).toBe(true);
        expect((await db.fleetHotel.findMany({where:scope.where,select:{id:true}})).map(h=>h.id)).toEqual(expected);
        const rows = await db.$queryRaw<{id:string}[]>`SELECT id FROM "FleetHotel" ${scope.sql()}`;
        expect(rows.map(h=>h.id)).toEqual(expected);
      }
    }
    const get = (url: string) => app.inject({ url, headers });
    const list = async (query = "") => (await get(hotels + "?" + query)).json();
    await assign([brand], [east]);
    await db.$executeRaw`INSERT INTO "JourneyHour" ("hotelId",simulated,service,hour,run,confirmed,failed,slow,recovered,unconfirmed)
      SELECT id,false,'wifi',date_trunc('hour',now() AT TIME ZONE 'UTC'),gen_random_uuid(),5,2,0,0,0 FROM "FleetHotel" WHERE id IN (${ids[0]},${ids[1]})`;
    const past=async()=> (await get("/api/fleet/guest-history?q="+prefix)).json();
    expect((await past()).rows.map((r:{id:string})=>r.id)).toEqual([ids[0]]);
    const visible=(await get("/api/fleet/journeys")).json();
    expect(visible.rows.map((r:{id:string})=>r.id)).toEqual([ids[0]]);
    expect((await get("/api/fleet/journeys?q=West")).json().total).toBe(0);
    expect((await get("/api/fleet/journeys/"+ids[0])).statusCode).toBe(200);
    expect((await get("/api/fleet/journeys/"+ids[1])).statusCode).toBe(404);
    const scoped=(await get("/api/fleet/quality")).json();
    expect(scoped.total).toBe(1);
    expect(scoped.rows.map((r:{id:string})=>r.id)).toEqual([ids[0]]);
    expect((await get("/api/fleet/quality?q=West")).json().total).toBe(0);
    const start = await list();
    expect(start.summary).toMatchObject({ hotels: 1, rooms: 100, averageScore:93, impacts:[], coverage:[], simulated:0, forecast:0, verified: 1, incident: 0 });
    expect(start.brands).toEqual([{ brand, count: 1 }]);
    expect(start.rows.map((row: { id: string }) => row.id)).toEqual([ids[0]]);
    for (const query of ["brand=", "brand=Other", "q=West", "filter=incident","filter=forecast","service=feeds","filter=lowScore"])
      expect((await list(query)).total).toBe(0);
    expect((await list("brand=Other")).summary.hotels).toBe(0);
    expect((await get(hotels + "/" + ids[0])).json().inventory).not.toHaveProperty("configuration");
    expect((await get(hotels + "/" + ids[1])).statusCode).toBe(404);
    for (const path of [options, users, hotels + "/bulk/history", hotels + "/" + ids[0] + "/actions"])
      expect((await get(path)).statusCode).toBe(403);
    expect((await app.inject({ url: options, headers: admin })).json()).toContainEqual({ brand, region: east, count: 1 });
    await assign([brand, prefix], []);
    expect((await list()).total).toBe(3);
    await assign([], [east]);
    expect((await list("brand=")).total).toBe(1);
    expect((await list()).total).toBe(4);
    await assign([brand], [west]);
    expect((await get("/api/fleet/journeys/"+ids[0])).statusCode).toBe(404);
    expect((await past()).rows.some((r:{id:string})=>r.id===ids[0])).toBe(false);
    expect((await get(hotels + "/" + ids[0])).statusCode).toBe(404);
    expect((await get(hotels + "/" + ids[1])).statusCode).toBe(200);
    await db.fleetHotel.update({ where: { id: ids[1] }, data: { brand: "Changed" } });
    expect((await list()).total).toBe(0);
    expect((await get(hotels + "/" + ids[1])).statusCode).toBe(404);
  } finally {
    await db.fleetHotel.deleteMany({ where: { id: { in: ids } } });
    await app.close();
    await db.$disconnect();
  }
}, 15000);
