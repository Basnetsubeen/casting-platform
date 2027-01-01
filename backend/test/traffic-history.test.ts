import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerTrafficHistory } from "../src/traffic-history.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL, HOUR = 3_600_000, T = Date.parse("2031-05-05T10:00:00Z");
describe.skipIf(!url)("traffic history on PostgreSQL", () => {
  const db = new PrismaClient({ datasourceUrl: url });
  let now = T + 10 * 60_000, rows: unknown[][] = [], asked: string[] = [], app: any, it_: any, desk: any, log: ReturnType<typeof registerTrafficHistory>;
  const get = async (q = "", headers = it_) => app.inject({ url: "/api/security/explore" + q, headers });
  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    await db.trafficHour.deleteMany(); await db.knownDevice.deleteMany({ where: { mac: "02:00:00:00:0e:01" } });
    await db.knownDevice.create({ data: { mac: "02:00:00:00:0e:01", name: "Office PC", updatedBy: "test" } });
    const built = await buildTestApp((a) => { log = registerTrafficHistory(a, db, async (path) => { asked.push(path); return { rows }; }, async () => ({ neighbours: [{ address: "10.10.20.7", mac: "02:00:00:00:0e:01", port: "port3" }] }), () => now); });
    app = built.app; it_ = bearer((await built.tokenFor("IT_TECHNICIAN")).token); desk = bearer((await built.tokenFor("FRONT_DESK")).token);
  });
  afterAll(async () => { await db.trafficHour.deleteMany(); await db.knownDevice.deleteMany({ where: { mac: "02:00:00:00:0e:01" } }); await app?.close(); await db.$disconnect(); });

  it("stores each hour once, replacing the hour that still grows", async () => {
    rows = [[T - HOUR, "port3", "web", "NL", "10.10.20.7", 1000, 10, 2], [T, "port3", "web", "NL", "10.10.20.7", 500, 5, 1]];
    await log.run();
    rows = [[T, "port3", "web", "NL", "10.10.20.7", 900, 9, 3], [T, "port2", "youtube", "US", "", 7000, 70, 4]];
    await log.run();
    expect(asked.at(-1)).toBe("/traffic/hours?after=" + T);
    const r = (await get("?range=24h")).json();
    expect(r.total).toEqual({ down: 8900, up: 89, connections: 9 });
    expect(r.series.down.reduce((n: number, v: number | null) => n + (v ?? 0), 0)).toBe(8900);
  });
  it("answers who, what and where at once, and narrows down on each", async () => {
    const all = (await get("?range=24h")).json();
    expect(all.app.map((x: any) => [x.key, x.down])).toEqual([["youtube", 7000], ["web", 1900]]);
    expect(all.device).toEqual([{ key: "10.10.20.7", name: "Office PC", down: 1900, up: 19, connections: 5 }]);
    const one = (await get("?range=24h&country=NL&app=web")).json();
    expect([one.total.down, one.network.map((x: any) => x.key)]).toEqual([1900, ["port3"]]);
  });
  it("says which apps a network used, and on how many days", async () => {
    const used = (q: string, headers = it_) => app.inject({ url: "/api/security/used-apps" + q, headers });
    await db.trafficHour.create({ data: { hour: new Date(T - 31 * 24 * HOUR), network: "port3", app: "anydesk", country: "", device: "", down: 1, up: 1, connections: 1 } });
    await db.trafficHour.create({ data: { hour: new Date(T - 29 * 24 * HOUR), network: "port3", app: "zoom", country: "", device: "", down: 1, up: 1, connections: 1 } });
    expect((await used("?network=port3")).json()).toEqual({ days: 2, of: 30, apps: ["web", "zoom"] });
    expect((await used("?network=vlan9")).json()).toEqual({ days: 0, of: 30, apps: [] });
    expect([(await used("?network=port3", desk)).statusCode, (await used("")).statusCode]).toEqual([403, 400]);
    await db.trafficHour.deleteMany({ where: { app: { in: ["anydesk", "zoom"] } } });
  });
  it("is for network staff and refuses anything odd", async () => {
    expect((await get("", desk)).statusCode).toBe(403);
    expect((await get("?range=2h")).statusCode).toBe(400);
    expect((await get("?range=24h&app=" + encodeURIComponent("x' OR 1=1"))).json().total.down).toBe(0);
  });
  it("keeps nothing it could not check, and forgets after 90 days", async () => {
    rows = [[T, "port3", "web", "NL", "10.10.20.7", -5, 0, 1]]; await log.run();
    expect((await get("?range=24h")).json().total.down).toBe(8900);
    now = T + 91 * 24 * HOUR; rows = []; await log.run();
    expect(await db.trafficHour.count()).toBe(0);
  });
});
