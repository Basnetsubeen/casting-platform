import sensible from "@fastify/sensible";
import { PrismaClient } from "@prisma/client";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { busyLevels, forecast, pastLine, registerCapacity, type Reading } from "../src/capacity.js";
import { saveSample } from "../src/trends.js";
vi.mock("../src/auth.js", () => ({ requirePermission: () => async () => undefined }));

const DAY = 86_400_000, TODAY = Date.parse("2027-03-01T02:00:00Z"), iso = (back: number, from = TODAY) => new Date(from - back * DAY).toISOString().slice(0, 10);
/** One value for each of the last `n` full days, oldest first. */
const days = (n: number, value: (day: number) => number) => Array.from({ length: n }, (_, i) => [iso(n - i), value(i)] as [string, number]);

describe("when something fills up", () => {
  it("needs four full weeks, and says how far it is", () => {
    expect(forecast(days(20, (i) => 100 + i), 1000, 0.85, iso(0))).toMatchObject({ state: "learning", days: 20 });
    expect(forecast([], 1000, 0.85, iso(0))).toMatchObject({ state: "learning", days: 0 });
  });
  it("draws a line through growth, and gives the earliest and latest day", () => {
    // 2 Mbps more each day, busier at weekends, and one night with a big event.
    const f = forecast(days(70, (i) => 400 + 2 * i + (i % 7 > 4 ? 60 : 0) + (i === 30 ? 900 : 0)), 1000, 0.85, iso(0));
    expect(f.state).toBe("filling"); if (f.state !== "filling") return;
    expect(f.now).toBeGreaterThan(570); expect(f.now).toBeLessThan(610);
    expect(f.inDays).toBeGreaterThan(110); expect(f.inDays).toBeLessThan(150);
    expect(f.early).toBeLessThanOrEqual(f.inDays); expect(f.late ?? Infinity).toBeGreaterThanOrEqual(f.inDays); expect(f.weekly).toBeCloseTo(14, 0);
  });
  it("calls noise, a fall and slow growth steady, and a full thing full", () => {
    expect(forecast(days(84, (i) => 400 + ((i * 7919) % 90)), 1000, 0.85, iso(0)).state).toBe("steady");
    expect(forecast(days(84, (i) => 800 - 3 * i), 1000, 0.85, iso(0)).state).toBe("steady");
    expect(forecast(days(84, (i) => 400 + 0.05 * i), 1000, 0.85, iso(0)).state).toBe("steady");
    expect(forecast(days(84, () => 900), 1000, 0.85, iso(0)).state).toBe("full");
    expect(forecast(days(84, (i) => 100 + 0.5 * i), 1000, 0.85, iso(0)).state).toBe("later");
  });
  it("forgets what was used before the last half year, and ignores today", () => {
    expect(forecast([...days(300, (i) => (i < 110 ? 10 : 300)), [iso(0), 5000]], 1000, 0.85, iso(0)).state).toBe("steady");
  });
});

describe("how busy a line was", () => {
  it("leaves out speed tests and single spikes, day by day", () => {
    const at = Date.parse("2027-03-01T00:00:00Z"), mbps = (v: number) => (v * 1e6 * 300) / 8;
    const day = Array.from({ length: 200 }, (_, i) => [at + i * 300_000, 1, 0, mbps(i === 50 ? 900 : i > 150 && i < 180 ? 400 : 20), mbps(5)] as [number, number, number, number, number]);
    const [d] = busyLevels({ id: "port1", day, tests: [{ at: at + 50 * 300_000 + 1000, down: 900, up: 90 }] }, () => "2027-03-01");
    expect(d).toEqual({ day: "2027-03-01", down: 400, up: 5 });
  });
});

describe("the capacity page", () => {
  let app: FastifyInstance, now: number, kept: any, cap: ReturnType<typeof registerCapacity>, readings: Reading[], past: [string, number][];
  const db = { siteConfig: { findUnique: async () => (kept ? { payload: kept } : null), upsert: async ({ update }: any) => { kept = update.payload; } } };
  const line = (value: number, limit = 1000): Reading => ({ key: "line/port1/down", kind: "line", name: "Fibre, download", unit: "Mbps", value, limit });
  beforeEach(() => { now = TODAY; kept = null; readings = [line(600)]; past = days(70, (i) => 460 + 4 * i); app = Fastify(); app.register(sensible);
    cap = registerCapacity(app, db as never, { read: async () => readings, past: async () => past }, () => now); });
  const get = async () => (await app.inject("/api/ops/capacity")).json(), items = async () => (await cap.review.list()).items;

  it("starts from the readings the hotel already has, and warns two months ahead", async () => {
    await cap.round();
    const body = await get(); expect(body.items).toMatchObject([{ name: "Fibre, download", forecast: { state: "filling" }, limit: 1000 }]);
    expect(body.items[0].points.length).toBeGreaterThan(60);
    expect(await items()).toMatchObject([{ title: "Fibre, download: nearly full in about 4 weeks", at: TODAY, choices: [{ id: "planned" }], alert: "Something in the hotel will soon be full" }]);
    await cap.review.decide("line/port1/down", "planned", { id: "1", name: "sam" }, "ordered 2 Gbps");
    expect(await items()).toMatchObject([{ settled: { by: "sam", note: "ordered 2 Gbps" } }]);
    now += 61 * DAY; expect((await items())[0]?.settled).toBeUndefined();
    await expect(cap.review.decide("line/port1/down", "x", { id: "1", name: "sam" }, "")).rejects.toThrow(/Choose/);
  });
  it("keeps the highest of a day, survives a source that is silent, and drops what is gone for a month", async () => {
    past = []; await cap.round(); readings = [line(300)]; now += 3_600_000; await cap.round();
    expect(kept.items["line/port1/down"].days.at(-1)[1]).toBe(600);
    readings = []; now += 10 * DAY; await cap.round(); expect((await get()).items).toHaveLength(1);
    now += 30 * DAY; await cap.round(); expect((await get()).items).toEqual([]);
  });
  it("starts again when the line gets a very different speed", async () => {
    await cap.round(); readings = [line(600, 5000)]; await cap.round();
    expect((await get()).items[0]).toMatchObject({ limit: 5000, forecast: { state: "later" } }); expect(await items()).toEqual([]);
  });
});

const url = process.env.FLEET_SCOPE_TEST_URL, real = url ? new PrismaClient({ datasourceUrl: url }) : null!, base = Date.UTC(2033, 0, 10);
const own = { at: { gte: new Date(base - 5 * DAY), lte: new Date(base + 5 * DAY) } };
afterAll(async () => { if (url) { await real.hotelSample.deleteMany({ where: own }); await real.$disconnect(); } });
describe.skipIf(!url)("past readings on PostgreSQL", () => {
  it("gives the busy level of each day", async () => {
    await real.hotelSample.deleteMany({ where: own });
    for (let i = 0; i < 100; i++) await saveSample(real, { down: i === 7 ? 999 : i < 90 ? 20 : 80, up: i === 3 ? null : 2 }, base + i * 300_000);
    expect(await pastLine(real, "down", "UTC", base + 2 * DAY)).toEqual([["2033-01-10", 80]]);
    expect(await pastLine(real, "up", "UTC", base + 2 * DAY)).toEqual([["2033-01-10", 2]]);
  });
});
