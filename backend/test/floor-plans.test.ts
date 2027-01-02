import { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { clashes, strongest, signal, WALLS, type Placed } from "../../cms/app/lib/coverage.js";
import { registerFloorPlans } from "../src/floor-plans.js";
import { bearer, buildTestApp } from "./helpers.js";

describe("estimated Wi-Fi coverage", () => {
  const at = (id: string, x: number, covers = [36], power: number | null = 18): Placed => ({ id, name: id, x, y: 0, power, covers });
  it("falls with distance, with walls and with the band", () => {
    // ITU-R P.1238: 20 log10(5500) + 30 log10(10) - 28 = 76.8 dB lost over ten metres.
    expect(signal(18, "5", WALLS.light.loss, 10)).toBeCloseTo(-58.8, 1);
    expect(signal(18, "5", WALLS.solid.loss, 10)).toBeLessThan(signal(18, "5", WALLS.light.loss, 10));
    expect(signal(18, "2.4", WALLS.light.loss, 10)).toBeGreaterThan(signal(18, "5", WALLS.light.loss, 10));
    // Right under an access point it stays a number.
    expect(signal(18, "5", WALLS.light.loss, 0)).toBe(signal(18, "5", WALLS.light.loss, 1));
  });
  it("takes the best access point at a place, and none when nothing sends", () => {
    expect(strongest([at("a", 0), at("b", 30)], "5", 30, 25, 0)?.point.id).toBe("b");
    expect(strongest([], "5", 30, 0, 0)).toBeNull();
  });
  it("names access points that share a channel and hear each other", () => {
    const pairs = clashes([at("a", 0), at("b", 9, [36, 40]), at("c", 5, [149]), at("d", 500)], "5", 30);
    expect(pairs.map((p) => [p.a.id, p.b.id, Math.round(p.metres)])).toEqual([["a", "b", 9]]);
  });
});

const url = process.env.FLEET_SCOPE_TEST_URL, PNG = Buffer.from("89504e470d0a1a0a0000000d", "hex").toString("base64");
describe.skipIf(!url)("floor plans on PostgreSQL", () => {
  const db = new PrismaClient({ datasources: { db: { url: url ?? "postgresql://x" } } });
  let app: FastifyInstance, it_: Record<string, string>, desk: Record<string, string>;
  beforeEach(async () => {
    await db.floorPlan.deleteMany();
    const built = await buildTestApp((a) => registerFloorPlans(a, db));
    app = built.app; it_ = bearer((await built.tokenFor("IT_TECHNICIAN")).token); desk = bearer((await built.tokenFor("FRONT_DESK")).token);
  });
  afterAll(() => db.$disconnect());
  const call = (method: "GET" | "POST" | "PUT" | "DELETE", path = "", payload?: object, headers = it_) => app.inject({ method, url: "/api/floor-plans" + path, headers, payload });
  const add = (name = "Level 1", dataBase64 = PNG) => call("POST", "", { name, mime: "image/png", dataBase64 });

  it("keeps a drawing and where its access points are", async () => {
    const { id, at } = (await add()).json();
    const body = { name: "Level 1", metres: 42.5, walls: "solid", points: [{ id: "AP-1", x: 0.25, y: 1 }], at };
    const saved = await call("PUT", "/" + id, body);
    expect(saved.statusCode).toBe(200);
    expect((await call("GET")).json()).toEqual([{ id, ...body, at: saved.json().at }]);
    const picture = await call("GET", `/${id}/picture`);
    expect([picture.headers["content-type"], picture.headers["x-content-type-options"], picture.rawPayload.toString("base64")]).toEqual(["image/png", "nosniff", PNG]);
    // Someone else saved in between.
    expect((await call("PUT", "/" + id, body)).statusCode).toBe(409);
    expect((await call("DELETE", "/" + id)).statusCode).toBe(204);
    for (const r of [call("GET", `/${id}/picture`), call("DELETE", "/" + id), call("PUT", "/" + id, body)]) expect((await r).statusCode).toBe(404);
  });
  it("refuses what isn't a picture, a name twice, and places off the drawing", async () => {
    expect((await add("Level 1", Buffer.from("<svg onload=alert(1)>").toString("base64"))).statusCode).toBe(400);
    expect((await call("POST", "", { name: "x", mime: "image/svg+xml", dataBase64: PNG })).statusCode).toBe(400);
    const { id, at } = (await add()).json();
    expect((await add("Level 1")).statusCode).toBe(409);
    const good = { name: "Level 1", metres: null, walls: "light", points: [], at }, p = { id: "a", x: 0, y: 0 };
    for (const bad of [{ metres: 0 }, { metres: 5000 }, { walls: "paper" }, { points: [{ ...p, x: 1.01 }] }, { points: [p, p] }, { name: " " }])
      expect((await call("PUT", "/" + id, { ...good, ...bad })).statusCode, JSON.stringify(bad)).toBe(400);
  });
  it("is only for people who run the network", async () => {
    const { id } = (await add()).json();
    for (const r of [call("GET", "", undefined, desk), call("GET", `/${id}/picture`, undefined, desk), call("POST", "", {}, desk), call("DELETE", "/" + id, undefined, desk)]) expect((await r).statusCode).toBe(403);
    expect((await app.inject({ url: `/api/floor-plans/${id}/picture` })).statusCode).toBe(401);
  });
});
