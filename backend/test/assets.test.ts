import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ending, registerAssets } from "../src/assets.js";
import { registerReview } from "../src/review.js";
import { bearer, buildTestApp } from "./helpers.js";

const now = new Date(2026, 11, 30, 12).getTime();

it("reminds from 60 days before, counted in whole days", () => {
  const e = (warrantyUntil: string | null, supportUntil: string | null = null) => ending({ warrantyUntil, supportUntil }, now)?.days ?? null;
  expect([e("2027-02-28"), e("2027-03-01"), e("2026-12-30"), e("2026-12-29"), e(null), e("2030-01-01", "2027-01-01")]).toEqual([60, null, 0, -1, null, 2]);
});

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL;
describe.skipIf(!url)("equipment and warranties, on PostgreSQL", () => {
  let db: PrismaClient, t: Awaited<ReturnType<typeof buildTestApp>>, boss: Record<string, string>;
  const one = { name: "Room TVs, 43 inch", quantity: 120, place: "Floors 2 to 9", serials: "", supplier: "Example Supplies", warrantyUntil: "2027-01-10", supportUntil: null, note: "" };
  const req = (method: string, path: string, payload?: object, headers = boss) => t.app.inject({ method: method as "GET", url: path, headers, payload });
  const waiting = async () => (await req("GET", "/api/ops/review")).json().items.filter((i: { settled?: object }) => !i.settled).map((i: { title: string }) => i.title);
  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    db = new PrismaClient({ datasourceUrl: url });
    t = await buildTestApp((app) => { registerReview(app, [registerAssets(app, db, () => now).review]); });
    boss = bearer((await t.tokenFor("ADMINISTRATOR")).token);
    await db.asset.deleteMany();
  });
  afterAll(async () => { await db.asset.deleteMany(); await t.app.close(); await db.$disconnect(); });

  it("asks once, stays quiet when arranged, and asks again for a new date", async () => {
    const { id } = (await req("POST", "/api/ops/assets", one)).json();
    expect(await waiting()).toEqual(["Room TVs, 43 inch: warranty ends in 11 days"]);
    expect((await req("POST", "/api/ops/review/warranty", { id, choice: "arranged", note: "Extended" })).statusCode).toBe(204);
    expect(await waiting()).toEqual([]);
    await req("PUT", "/api/ops/assets/" + id, { ...one, place: "Floors 2 to 10" });
    expect(await waiting()).toEqual([]);
    await req("PUT", "/api/ops/assets/" + id, { ...one, warrantyUntil: "2027-02-01" });
    expect(await waiting()).toHaveLength(1);
  });
  it("refuses dates that don't exist, and staff without the right", async () => {
    expect((await req("POST", "/api/ops/assets", { ...one, warrantyUntil: "2027-02-30" })).statusCode).toBe(400);
    expect((await req("GET", "/api/ops/assets", undefined, bearer((await t.tokenFor("FRONT_DESK")).token))).statusCode).toBe(403);
  });
});
