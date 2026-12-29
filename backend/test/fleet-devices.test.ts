import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InventoryCache } from "../src/fleet/inventory-cache.js";
import { Redis } from "ioredis";
import { registerFleet } from "../src/fleet/routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL, db = url ? new PrismaClient({ datasourceUrl: url }) : null!, tag = "d" + randomUUID().slice(0, 7);
describe.skipIf(!url)("devices across hotels", () => {
  let ctx: Awaited<ReturnType<typeof buildTestApp>>, admin: { authorization: string };
  const get = (query: Record<string, string>, headers = admin) => ctx.app.inject({ method: "GET", url: "/api/fleet/devices?" + new URLSearchParams(query), headers });
  let client: Redis | undefined;
  const now = new Date();
  const hotel = async (name: string, region: string, received: Date) => {
    const tv = (room: string, status: string, firmware: string) => ({ id: randomUUID(), room, kind: "tv", platform: "lg-webos", status, checked: null, seen: null, brand: "LG", model: "55" + tag, firmware });
    await db.fleetHotel.create({ data: { id: tag + name, name: "Hotel " + name, region, keyHash: randomUUID(), received, inventory: { devices: [tv("101", "online", "1.0"), tv("102", "offline", "2.0"), { ...tv("103", "online", ""), kind: "cast-dongle", model: "Cast" + tag }] } } });
  };
  beforeAll(async () => {
    if (process.env.FLEET_TEST_REDIS) {
      client = new Redis(process.env.FLEET_TEST_REDIS, { lazyConnect: true, maxRetriesPerRequest: 0 });
      await client.connect();
    }
    ctx = await buildTestApp((a) => registerFleet(a, db, undefined, client && new InventoryCache(client, tag))); admin = bearer((await ctx.tokenFor("ADMINISTRATOR")).token);
    await hotel("a", "R" + tag, now); await hotel("b", "S" + tag, now); await hotel("c", "S" + tag, new Date(+now - 3_600_000));
    await db.fleetHotel.create({ data: { id: tag + "empty", name: "Never reported", region: "R" + tag } });
  });
  afterAll(async () => { client?.disconnect(); await db.fleetFirmware.deleteMany({ where: { model: { endsWith: tag } } }); await db.fleetHotel.deleteMany({ where: { id: { startsWith: tag } } }); await ctx.app.close(); await db.$disconnect(); });

  it("finds devices in every hotel, faults first, and never trusts a hotel that went quiet", async () => {
    const all = (await get({ q: tag })).json();
    expect(all.total).toBe(9);
    expect(all.counts).toEqual({ online: 4, offline: 2, unknown: 3 });
    expect(all.rows.slice(0, 2)).toMatchObject([{ id: tag + "a", room: "102", status: "offline" }, { id: tag + "b", room: "102", status: "offline" }]);
  });
  it("shows which versions a model runs, and filters by them", async () => {
    const { models } = (await get({ q: tag, kind: "tv" })).json();
    expect(models).toEqual([{ model: "LG 55" + tag, firmware: "1.0", devices: 3, hotels: 3, faults: 0, target: null }, { model: "LG 55" + tag, firmware: "2.0", devices: 3, hotels: 3, faults: 2, target: null }]);
    expect((await get({ q: tag, model: "LG 55" + tag, firmware: "2.0", status: "offline" })).json().total).toBe(2);
    expect((await get({ q: tag, region: "R" + tag })).json().total).toBe(3);
  });
  it("finds devices that are not on the version chosen for their model", async () => {
    const model = "LG 55" + tag, put = (payload: object, headers = admin) => ctx.app.inject({ method: "PUT", url: "/api/fleet/firmware", headers, payload });
    expect((await put({ model, version: "2.0" }, bearer((await ctx.tokenFor("VIEWER")).token))).statusCode).toBe(403);
    expect((await put({ model, version: "" })).statusCode).toBe(400);
    expect((await put({ model, version: "2.0" })).statusCode).toBe(200);
    const all = (await get({ q: tag })).json(), off = (await get({ q: tag, off: "1" })).json();
    // A device that doesn't report its version can't be judged.
    expect([all.off, all.total, off.total]).toEqual([3, 9, 3]);
    expect(off.rows.every((r: { firmware: string; target: string }) => r.firmware === "1.0" && r.target === "2.0")).toBe(true);
    expect(all.models[0].target).toBe("2.0");
    expect(all.coverage).toEqual({ drift: 2, aligned: 2, missing: 2, unverified: 3 });
    const drift = (await get({ q: tag, policy: "drift" })).json();
    expect(drift.total).toBe(2);
    expect(drift.counts).toMatchObject({ online: 2, offline: 0, unknown: 0 });
    expect(drift.rows[0]).toMatchObject({ firmware: "1.0", target: "2.0", policy: "drift", platform: "lg-webos" });
    expect((await get({ policy: "invalid" })).statusCode).toBe(400);
    expect((await get({ q: drift.rows[0].endpoint })).json().total).toBe(1);
    await put({ model, version: null });
    expect((await get({ q: tag, off: "1" })).json().total).toBe(0);
  });
  it("checks membership, revocation and service status even on warm reads", async () => {
    const { token, user } = await ctx.tokenFor("VIEWER");
    const where = { id: tag + "a" };
    const region = "R" + tag;
    user.fleetRegions = [region];
    const read = async () => (await get({ q: tag }, bearer(token))).json();
    const start = await read();
    expect(start.total).toBe(3);
    expect(start.coverage).toEqual({ unassigned: 2, missing: 1 });
    if (client) expect((await read()).sampled).toBe(start.sampled);
    try {
      await db.fleetHotel.update({ where, data: { managerDown: true } });
      expect((await read()).coverage).toEqual({ unverified: 3 });
      await db.fleetHotel.update({ where, data: { managerDown: false, keyHash: null } });
      expect((await read()).rows[0]).toMatchObject({ reason: "revoked", status: "unknown" });
      await db.fleetHotel.update({ where, data: { region: "moved" } });
      expect((await read()).total).toBe(0);
    } finally {
      await db.fleetHotel.update({ where, data: { region, managerDown: false, keyHash: randomUUID() } });
    }
  });
  it("shows a limited account only its own hotels, and refuses bad filters and guests", async () => {
    const { token, user } = await ctx.tokenFor("VIEWER");
    user.fleetRegions = ["R" + tag];
    const mine = (await get({ q: tag }, bearer(token))).json();
    expect([mine.total, new Set(mine.rows.map((r: { id: string }) => r.id))]).toEqual([3, new Set([tag + "a"])]);
    // Asking for another region narrows nothing open.
    expect((await get({ q: tag, region: "S" + tag }, bearer(token))).json().total).toBe(0);
    expect((await get({ page: "0" })).statusCode).toBe(400);
    expect((await get({}, { authorization: "" })).statusCode).toBe(401);
  });
});
