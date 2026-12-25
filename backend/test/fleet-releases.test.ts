import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { holding, openReleases, releaseFor } from "../src/fleet/releases.js";
import { registerFleet } from "../src/fleet/routes.js";
import { tonight, UpdateClient, type UpdateState } from "../src/fleet/update-client.js";
import { bearer, buildTestApp } from "./helpers.js";

const now = Date.now(), HOUR = 3_600_000;
const state = (over: Partial<UpdateState> = {}): UpdateState => ({ step: "idle", version: null, release: "1.3.0", problem: null, percent: null, at: now, ...over });
const release = (version: string, over: object = {}) => ({ version, url: "https://get.example/" + version, state: "first", first: ["a"], unitId: null as string | null, ...over });

describe("which release a hotel gets", () => {
  it("goes to the first hotels, then to everyone in its part, and the newest wins", () => {
    const a = { id: "a", units: ["eu"] }, b = { id: "b", units: ["eu"] }, c = { id: "c", units: ["us"] };
    const pick = (rows: ReturnType<typeof release>[], h: typeof a) => releaseFor(rows, h)?.version ?? null;
    expect([a, b].map((h) => pick([release("1.4.0")], h))).toEqual(["1.4.0", null]);
    const open = release("1.4.0", { state: "all", unitId: "eu" });
    expect([a, b, c].map((h) => pick([open], h))).toEqual(["1.4.0", "1.4.0", null]);
    expect(pick([open, release("1.10.0"), release("1.9.0")], a)).toBe("1.10.0");
    expect(pick([open, release("1.10.0", { state: "stopped" })], a)).toBe("1.4.0");
  });
  it("opens to everyone only after the first hotels have run it long enough and are well", () => {
    const h = (over: object = {}) => ({ name: "Alpha", received: new Date(now), healthScore: 95, update: state({ step: "done", version: "1.4.0", release: "1.4.0", at: now - 25 * HOUR }), ...over });
    const r = { version: "1.4.0", wait: 24 };
    expect(holding(r, [h()], 1, now)).toBeNull();
    expect(holding({ ...r, wait: null }, [h()], 1, now)).toMatch(/when you say so/);
    expect(holding(r, [h()], 2, now)).toMatch(/no longer reports/);
    expect(holding(r, [h({ healthScore: 60 })], 1, now)).toMatch(/health/);
    expect(holding(r, [h({ received: new Date(now - HOUR) })], 1, now)).toMatch(/offline/);
    expect(holding(r, [h({ update: state({ step: "done", version: "1.4.0", at: now - HOUR }) })], 1, now)).toMatch(/less than 24 hours/);
    expect(holding(r, [h({ update: state({ step: "waiting", version: "1.4.0" }) })], 1, now)).toMatch(/not finished/);
  });
});

describe("at the hotel", () => {
  it("restarts between two and five, tonight or tomorrow", () => {
    const at = (h: number) => { const t = tonight(new Date(2026, 11, 26, h, 30)); return [new Date(t.from * 1000), new Date(t.to * 1000)].map((d) => `${d.getDate()} ${d.getHours()}`); };
    expect(at(1)).toEqual(["26 2", "26 5"]);
    expect(at(3)).toEqual(["26 2", "26 5"]);
    expect(at(5)).toEqual(["27 2", "27 5"]);
    expect(at(22)).toEqual(["27 2", "27 5"]);
  });
  it("asks the hub only when something changed, and passes on only an address it can trust", async () => {
    let device: unknown = state(), answer: unknown = { version: "1.4.0", url: "https://get.example/1.4.0" };
    const told: unknown[] = [], sent: unknown[] = [];
    const c = new UpdateClient({ device: async (offer) => { if (offer) sent.push(offer); return device; }, hub: async (s) => { told.push(s); return answer; } });
    await c.offered(null);
    expect(told).toEqual([]);
    await c.offered("1.4.0"); await c.offered("1.4.0");
    expect(told).toHaveLength(1);
    expect(sent).toEqual(Array(2).fill({ version: "1.4.0", url: "https://get.example/1.4.0", restart: tonight() }));
    device = state({ step: "downloading", version: "1.4.0", percent: 40 });
    await c.offered("1.4.0");
    expect(told).toHaveLength(2);
    answer = { version: null };
    await c.offered("none");
    expect(sent.at(-1)).toEqual({ version: null });
    answer = { version: "1.5.0", url: "http://get.example/1.5.0" };
    await c.offered("1.5.0");
    expect(sent.at(-1)).toEqual({ version: null });
    device = null;
    await c.offered("1.6.0");
    expect(told).toHaveLength(4);
  });
});

const url = process.env.FLEET_SCOPE_TEST_URL, db = url ? new PrismaClient({ datasourceUrl: url }) : null!, tag = randomUUID().slice(0, 8);
describe.skipIf(!url)("on the hub", () => {
  let ctx: Awaited<ReturnType<typeof buildTestApp>>, admin: { authorization: string }, major = 900_000 + Math.floor(Math.random() * 90_000);
  const call = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, payload?: object, headers: Record<string, string> = admin) => ctx.app.inject({ method, url: "/api/fleet/" + path, headers, ...(payload ? { payload } : {}) });
  const hotel = async (name: string) => ({ id: tag + name, key: (await call("POST", "hotels", { id: tag + name, name: name + tag, region: "R" + tag })).json().key as string });
  type H = Awaited<ReturnType<typeof hotel>>;
  const chosen = async (h: H) => (await call("POST", "report/" + h.id, { version: 1, captured: new Date().toISOString(), controls: [], rooms: [], devices: [] }, bearer(h.key))).headers["x-updates"];
  const says = async (h: H, s: Partial<UpdateState>) => (await call("POST", `report/${h.id}/update`, state(s), bearer(h.key))).json();
  const add = (version: string, first: H[], over: object = {}) => call("POST", "releases", { version, url: "https://get.example/" + version, notes: "", unitId: null, first: first.map((h) => h.id), wait: 24, ...over });
  const seen = async (version: string) => (await call("GET", "releases")).json().releases.find((r: { version: string }) => r.version === version);
  beforeAll(async () => { ctx = await buildTestApp((a) => registerFleet(a, db)); admin = bearer((await ctx.tokenFor("ADMINISTRATOR")).token); });
  afterAll(async () => {
    await db.fleetRelease.deleteMany({ where: { version: { startsWith: major + "." } } });
    await db.fleetHotel.deleteMany({ where: { id: { startsWith: tag } } });
    await db.fleetUnit.deleteMany({ where: { name: "R" + tag } });
    await ctx.app.close(); await db.$disconnect();
  });

  it("goes to one hotel, waits, then opens to all by itself", async () => {
    const a = await hotel("a"), b = await hotel("b"), v = major + ".1.0";
    expect((await add(v, [a])).statusCode).toBe(201);
    expect((await add(v, [a])).statusCode).toBe(409);
    expect([await chosen(a), await chosen(b)]).toEqual([v, "none"]);
    expect(await says(a, {})).toEqual({ version: v, url: "https://get.example/" + v });
    expect(await says(b, {})).toEqual({ version: null });
    await says(a, { step: "done", version: v, release: v, at: now - 23 * HOUR });
    await openReleases(db);
    expect(await seen(v)).toMatchObject({ state: "first", holding: expect.stringMatching(/less than 24/), first: [{ id: a.id }] });
    await says(a, { step: "done", version: v, release: v, at: now - 25 * HOUR });
    await openReleases(db);
    expect(await seen(v)).toMatchObject({ state: "all", changedBy: "Automatic" });
    expect(await chosen(b)).toBe(v);
    expect((await call("PUT", "releases/" + v, { state: "stopped" })).statusCode).toBe(200);
  });
  it("stops by itself when a first hotel goes back, and drops it everywhere", async () => {
    const c = await hotel("c"), d = await hotel("d"), v = major + ".2.0";
    await add(v, [c, d]);
    await says(d, { step: "waiting", version: v });
    expect(await says(c, { step: "returned", version: v, problem: "It did not pass." })).toEqual({ version: null });
    expect(await seen(v)).toMatchObject({ state: "stopped", reason: expect.stringMatching(/^1 hotel did not pass/) });
    expect(await chosen(d)).toBe("none");
    expect((await call("GET", "releases")).json().hotels.find((h: { id: string }) => h.id === c.id)).toMatchObject({ step: "returned", problem: "It did not pass." });
    for (const state of ["all", "first"]) expect((await call("PUT", "releases/" + v, { state })).statusCode).toBe(409);
    expect((await call("DELETE", "releases/" + v)).statusCode).toBe(204);
  });
  it("lets an open release go on after one failure, and stops it after three together", async () => {
    const [e, f, g, h] = [await hotel("e"), await hotel("f"), await hotel("g"), await hotel("h")], v = major + ".3.0";
    await add(v, [e]);
    expect((await call("DELETE", "releases/" + v)).statusCode).toBe(409);
    expect((await call("PUT", "releases/" + v, { state: "all" })).statusCode).toBe(200);
    await says(f, { step: "returned", version: v });
    expect((await seen(v)).state).toBe("all");
    await Promise.all([g, h].map((x) => says(x, { step: "returned", version: v })));
    expect(await seen(v)).toMatchObject({ state: "stopped", reason: expect.stringMatching(/^3 hotels/) });
  });
  it("refuses unknown hotels, an open address, another hotel's key and anyone but an administrator", async () => {
    const i = await hotel("i"), j = await hotel("j"), v = major + ".4.0";
    expect((await add(v, [{ id: "nobody", key: "" }])).statusCode).toBe(400);
    expect((await add(v, [i], { url: "http://get.example/x" })).statusCode).toBe(400);
    expect((await add(v, [])).statusCode).toBe(400);
    expect((await add("1.4", [i])).statusCode).toBe(400);
    expect((await add(v, [i], { unitId: "nowhere" })).statusCode).toBe(404);
    expect((await call("POST", `report/${i.id}/update`, state(), bearer(j.key))).statusCode).toBeGreaterThanOrEqual(401);
    const viewer = bearer((await ctx.tokenFor("VIEWER")).token);
    for (const [method, path] of [["GET", "releases"], ["POST", "releases"], ["PUT", "releases/" + v], ["DELETE", "releases/" + v]] as const)
      expect((await call(method, path, method === "GET" ? undefined : {}, viewer)).statusCode).toBe(403);
  });
});
