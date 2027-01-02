import { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { BARRIERS, CEILING, clashes, strongest, suggest, signal, WALLS, type Barrier, type Placed } from "../../cms/app/lib/coverage.js";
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
  it("suggests just enough places for calls in every corner, and none where it is covered already", () => {
    const area = { x: 10, y: 5, w: 60, h: 20 }, planned = (spots: { x: number; y: number }[]): Placed[] => spots.map((s, i) => ({ id: "plan:" + i, name: "", power: null, covers: [], ...s }));
    const worst = (points: Placed[], loss: number) => Math.min(...Array.from({ length: 61 * 21 }, (_, i) => strongest(points, "5", loss, 10 + i % 61, 5 + Math.floor(i / 61))!.dbm));
    for (const { loss } of Object.values(WALLS)) {
      const spots = suggest(area, [], "5", loss)!;
      expect(worst(planned(spots), loss)).toBeGreaterThanOrEqual(-67);
      expect(spots.every((s) => s.x > 10 && s.x < 70 && s.y > 5 && s.y < 25)).toBe(true);
    }
    // Two reach 18.8 m each through light walls; one can't reach both ends of 60 m.
    expect(suggest(area, [], "5", WALLS.light.loss)).toEqual([{ x: 25, y: 15 }, { x: 55, y: 15 }]);
    expect(suggest(area, planned([{ x: 25, y: 15 }]), "5", WALLS.light.loss)).toEqual([{ x: 55, y: 15 }]);
    expect(suggest({ x: 0, y: 0, w: 2000, h: 2000 }, [], "6", WALLS.solid.loss)).toBeNull();
    expect(suggest({ x: 3, y: 3, w: 0, h: 9 }, [], "5", WALLS.light.loss)).toEqual([]);
  });
  const wall = (x1: number, y1: number, x2: number, y2: number, kind: Barrier["kind"] = "concrete"): Barrier => ({ x1, y1, x2, y2, kind });
  it("loses what each drawn wall in the way takes, and more on 5 than on 2.4 GHz", () => {
    const one = [at("a", 0)], free = strongest(one, "5", 30, 10, 0)!.dbm;
    expect(free - strongest(one, "5", 30, 10, 0, [wall(5, -5, 5, 5)])!.dbm).toBeCloseTo(BARRIERS.concrete.loss["5"]);
    expect(free - strongest(one, "5", 30, 10, 0, [wall(5, -5, 5, 5), wall(7, -5, 7, 5, "brick")])!.dbm).toBeCloseTo(BARRIERS.concrete.loss["5"] + BARRIERS.brick.loss["5"]);
    // Beside the path, behind the place, and along the path: not in the way.
    for (const w of [wall(5, 1, 5, 5), wall(12, -5, 12, 5), wall(2, 0, 8, 0)]) expect(strongest(one, "5", 30, 10, 0, [w])!.dbm).toBe(free);
    for (const b of Object.values(BARRIERS)) expect(b.loss["5"]).toBeGreaterThan(b.loss["2.4"]);
  });
  it("takes the access point on this side of a wall, not the nearer one behind it", () => {
    const two = [at("near", 0), at("far", 30)];
    expect(strongest(two, "5", 30, 10, 0)!.point.id).toBe("near");
    expect(strongest(two, "5", 30, 10, 0, [wall(5, -5, 5, 5)])!.point.id).toBe("far");
    expect(clashes([at("a", 0), at("b", 9)], "5", 30, [wall(5, -5, 5, 5)])).toEqual([]);
  });
  it("hears the floor above or below through the ceiling, and plans with it", () => {
    const up: Placed = { ...at("up", 0), other: true }, flat = at("flat", 0), dbm = (p: Placed, x: number) => strongest([p], "5", 30, x, 0)!.dbm;
    // Right above is three metres away and a ceiling.
    expect(dbm(up, 0)).toBeCloseTo(signal(18, "5", 30, 3) - CEILING["5"]);
    // Far off, the three metres no longer matter but the ceiling does.
    expect(dbm(flat, 40) - dbm(up, 40)).toBeCloseTo(CEILING["5"], 0);
    expect(strongest([up, at("here", 20)], "5", 30, 12, 0)!.point.id).toBe("here");
    // Close above each other on one channel they take turns. Two on other floors are not this floor's business.
    expect(clashes([flat, up], "5", 30).map((p) => [p.a.id, p.b.id, p.metres])).toEqual([["flat", "up", 3]]);
    expect(clashes([up, { ...up, id: "up2" }], "5", 30)).toEqual([]);
    expect(clashes([flat, { ...up, x: 60 }], "5", 30)).toEqual([]);
    const area = { x: -4, y: -4, w: 8, h: 8 };
    expect(suggest(area, [], "2.4", 22)).toHaveLength(1);
    expect(suggest(area, [up], "2.4", 22)).toEqual([]);
  });
  it("adds places behind drawn walls until every part is good for calls", () => {
    const area = { x: 0, y: 0, w: 40, h: 30 }, walls = [wall(20, 0, 20, 30), wall(0, 15, 40, 15)], loss = WALLS.light.loss, open = suggest(area, [], "5", loss)!;
    const spots = suggest(area, [], "5", loss, walls)!, placed: Placed[] = spots.map((s, i) => ({ id: "plan:" + i, name: "", power: null, covers: [], ...s }));
    expect(spots.length).toBeGreaterThan(open.length); expect(spots.length).toBeLessThanOrEqual(6);
    const bad = Array.from({ length: 79 * 59 }, (_, i) => ({ x: 0.5 + (i % 79) / 2, y: 0.5 + Math.floor(i / 79) / 2 })).filter((p) => strongest(placed, "5", loss, p.x, p.y, walls)!.dbm < -67);
    expect(bad.length / (79 * 59)).toBeLessThan(0.01);
    expect(suggest(area, placed, "5", loss, walls)).toEqual([]);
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
    const body = { name: "Level 1", metres: 42.5, walls: "solid", points: [{ id: "AP-1", x: 0.25, y: 1 }], barriers: [{ x1: 0, y1: 0.5, x2: 1, y2: 0.5, kind: "brick" }], below: null, anchor: { x: 0.1, y: 0.9, tall: 0.5 }, at };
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
    const good = { name: "Level 1", metres: null, walls: "light", points: [], barriers: [], below: null, anchor: null, at }, p = { id: "a", x: 0, y: 0 };
    for (const bad of [{ metres: 0 }, { metres: 5000 }, { walls: "paper" }, { points: [{ ...p, x: 1.01 }] }, { points: [p, p] }, { below: id }, { anchor: { x: 2, y: 0, tall: 1 } }, { anchor: { x: 0, y: 0, tall: 0 } }, { barriers: [{ x1: 0, y1: 0, x2: 2, y2: 0, kind: "brick" }] }, { barriers: [{ x1: 0, y1: 0, x2: 1, y2: 0, kind: "paper" }] }, { name: " " }])
      expect((await call("PUT", "/" + id, { ...good, ...bad })).statusCode, JSON.stringify(bad)).toBe(400);
  });
  it("is only for people who run the network", async () => {
    const { id } = (await add()).json();
    for (const r of [call("GET", "", undefined, desk), call("GET", `/${id}/picture`, undefined, desk), call("POST", "", {}, desk), call("DELETE", "/" + id, undefined, desk)]) expect((await r).statusCode).toBe(403);
    expect((await app.inject({ url: `/api/floor-plans/${id}/picture` })).statusCode).toBe(401);
  });
});
