import { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { registerFleet } from "../src/fleet/routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const hotels = "/api/fleet/hotels";
it("limits changes to administrators and never touches reporting keys", async () => {
  const updateMany = vi.fn().mockResolvedValue({ count: 1 });
  const findUnique = vi.fn().mockResolvedValue({ region: "East", siteGroup: "Generic" });
  const tx = {
    $executeRaw: vi.fn(),
    fleetHotel: { updateMany, findUnique },
    fleetUnit: { findMany: async () => [{ id: "east", parentId: null, kind: "REGION", name: "East" }], create: async ({ data }: { data: object }) => data },
  };
  const db = { ...tx, $transaction: (work: (t: typeof tx) => unknown) => work(tx) } as unknown as PrismaClient;
  const { app, tokenFor } = await buildTestApp(a => registerFleet(a, db));
  try {
    const admin = bearer((await tokenFor("ADMINISTRATOR")).token);
    const viewer = bearer((await tokenFor("VIEWER")).token);
    const change = (headers: typeof admin, payload: object) =>
      app.inject({ method: "POST", url: hotels + "/au-1/brand", headers, payload });
    expect((await change(viewer, { brand: "New" })).statusCode).toBe(403);
    for (const payload of [{}, { brand: "x".repeat(81) }, { brand: "New", keyHash: "x" }])
      expect((await change(admin, payload)).statusCode).toBe(400);
    expect(updateMany).not.toHaveBeenCalled();
    expect((await change(admin, { brand: "  The   Haven " })).statusCode).toBe(200);
    expect(updateMany).toHaveBeenLastCalledWith({ where: { id: "au-1" }, data: {
      region: "East", siteGroup: "Generic", brand: "The Haven", unitId: expect.any(String), units: ["east", expect.any(String)] } });
    expect((await change(admin, { brand: "" })).json().brand).toBeNull();
    findUnique.mockResolvedValueOnce(null);
    expect((await change(admin, { brand: "Test" })).statusCode).toBe(404);
  } finally {
    await app.close();
  }
});

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_BRAND_TEST_URL;
it.skipIf(!url)("scopes counts, status, search and pages in PostgreSQL", async () => {
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_brand_test");
  const db = new PrismaClient({ datasourceUrl: url });
  const { app, tokenFor } = await buildTestApp(a => registerFleet(a, db));
  const created: string[] = [];
  try {
    expect(await db.fleetHotel.count()).toBe(0);
    const headers = bearer((await tokenFor("ADMINISTRATOR")).token);
    const viewer = bearer((await tokenFor("VIEWER")).token);
    const brand = "Hôtel 50%_ & Co";
    for (let n = 0; n < 54; n++) {
      const result = await app.inject({ method: "POST", url: hotels, headers,
        payload: { id: "au-" + n, name: "Hotel " + n, region: n % 2 ? "East" : "West",
          brand: n < 27 ? brand : n === 53 ? undefined : "Hôtel 5000 & Co" } });
      expect(result.statusCode).toBe(201);
      created.push(result.json().id);
    }
    await db.fleetHotel.updateMany({ where: { brand }, data: { rooms: 100 } });
    const get = async (query = "") => {
      const response = await app.inject({ url: hotels + "?" + query, headers: viewer });
      expect(response.statusCode).toBe(200);
      return response.json();
    };
    const scope = new URLSearchParams({ brand }).toString();
    const result = await get(scope + "&page=2");
    expect(result.summary).toMatchObject({ hotels: 27, rooms: 2700 });
    expect(result.rows).toHaveLength(2);
    expect(result.brands).toHaveLength(3);
    expect(result.rows[0].brand).toBe(brand);
    expect(result.rows[0]).not.toHaveProperty("keyHash");
    expect((await get(scope + "&q=east&filter=waiting")).total).toBe(13);
    expect((await get(scope + "&filter=offline")).total).toBe(0);
    expect((await get("brand=")).total).toBe(1);
    expect((await get()).total).toBe(54);
    expect((await app.inject({ method: "POST", url: hotels + "/au-0/brand", headers, payload: { brand: "" } })).statusCode).toBe(200);
    expect((await get("brand=")).total).toBe(2);
    expect((await get(scope)).summary.rooms).toBe(2600);
  } finally {
    try {
      if (created.length) await db.fleetHotel.deleteMany({ where: { id: { in: created } } });
    } finally {
      await app.close();
      await db.$disconnect();
    }
  }
}, 20000);
