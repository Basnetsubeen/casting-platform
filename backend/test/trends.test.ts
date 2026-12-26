import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it } from "vitest";
import { registerFleetTrends } from "../src/fleet/trends.js";
import { castingSample } from "../src/fleet/casting.js";
import { hotelReadings } from "../src/hotel-readings.js";
import { pruneUsage, saveUsage } from "../src/fleet/trends.js";
import { figures, readMonth } from "../src/month.js";
import { gather, HOTEL_READINGS, METRICS, readTrends, readWeek, saveSample, STEP } from "../src/trends.js";
import { buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL, db = url ? new PrismaClient({ datasourceUrl: url }) : null!;
const HOUR = 3_600_000, DAY = 24 * HOUR;
// Far from any real reading, so these rows can only be this test's own.
const base = Date.UTC(2031, 0, 6, 12), own = { at: { gte: new Date(base - 400 * DAY), lte: new Date(base + DAY) } };
const hotels = ["trend-a", "trend-b"];
afterAll(async () => { if (url) { await db.hotelSample.deleteMany({ where: own }); await db.fleetHotel.deleteMany({ where: { id: { in: hotels } } }); await db.$disconnect(); } });

describe("what each reading means", () => {
  const db0 = { castSession: { count: async () => 3 }, roomTablet: { findMany: async () => [{ lastSeen: new Date(base) }, { lastSeen: new Date(base - HOUR) }] }, iptvChannel: { findMany: async () => [{ kind: "TV", source: "a", backupSource: null }, { kind: "TV", source: "b", backupSource: "a" }] }, roomRequest: { count: async () => 1 }, room: { findMany: async () => [{ isActive: true, guestDisplayName: "x", reservationId: null, guestDeparture: null }, { isActive: true, guestDisplayName: null, reservationId: null, guestDeparture: null }] } } as unknown as PrismaClient;
  it("counts, and leaves out what could not be read", async () => {
    let stale = false, count = 5, state = "running";
    const sources = hotelReadings({ db: db0, now: () => base, sessions: async () => 40, health: { probeStale: () => stale, view: (c) => ({ primary: { status: "unhealthy" }, backup: c.backupSource ? { status: "healthy" } : null }) },
      devices: async () => ({ status: 200, body: [{ kind: "tv", platform: "lg", castBuiltIn: true, state: { status: "online", nowPlaying: { title: "x" } } }, { kind: "cast-dongle", platform: "chromecast", state: { status: "offline" } }, { kind: "tv", platform: "lg", state: { status: "unknown" } }] }),
      lines: async () => ({ status: 200, body: { lines: [{ day: [[base - STEP, 1, 0, 37_500_000, 3_750_000], [base, 1, 0, 9e9, 0]] }, { day: [[base - STEP, 1, 0, 37_500_000, 0]] }] } }),
      security: async (p) => ({ status: 200, body: p === "/status" ? { state } : { threats: [{ count, blocked: true }, { count: 2, blocked: false }] } }) });
    expect(await gather(sources)).toEqual({ tvs: 2, tvsUp: 1, casts: 2, castsUp: 1, casting: 1, phones: 3, guests: 40, down: 2, up: 0.1, tablets: 2, tabletsUp: 1, channels: 2, channelsDown: 1, requests: 1, occupied: 1 });
    count = 9; stale = true;
    expect(await gather(sources)).toMatchObject({ threats: 4, blocked: 4, channelsDown: null });
    state = "down";
    expect(await gather(sources)).not.toHaveProperty("threats");
    expect(await gather([async () => ({ guests: 1 }), async () => { throw new Error("down"); }])).toEqual({ guests: 1 });
  });
});

describe("a month in figures", () => {
  const hour = (v: object) => ({ day: "2031-01-06", at: new Date(base), n: 12, ...v }) as Parameters<typeof figures>[0][number];
  it("weighs availability by devices, adds up traffic, and leaves what was never read unknown", () => {
    const f = figures([hour({ tvs: 100, tvsUp: 90, down: 80, casting: 4, threatsSum: 2 }), hour({ tvs: 10, tvsUp: 10, down: 80, casting: null, n: 6 }), hour({ tvs: 50, tvsUp: null })], 12, 1);
    expect(f).toMatchObject({ tvs: 90.91, casting: 4, threats: 2, casts: null, channels: null, guests: null });
    // 80 Mbps is 36 GB an hour, for an hour and a half.
    expect(f.downGb).toBe(54);
  });
});

describe.skipIf(!url)("history", () => {
  it("averages, keeps gaps, and never turns a missing reading into zero", async () => {
    for (const [ago, guests, down] of [[10, 10, null], [5, 30, 4], [120, 80, 9]] as const) await saveSample(db, { guests, down }, base - ago * 60_000);
    await saveSample(db, { guests: 999 }, base - 5 * 60_000 + 1000);
    const day = await readTrends(db, "24h", base), at = (min: number) => day.times.indexOf(base - min * 60_000);
    expect([day.series.guests[at(5)], day.series.guests[at(10)], day.series.guests[at(15)], day.series.down[at(10)]]).toEqual([30, 10, null, null]);
    expect(day.top.guests).toEqual({ value: 80, at: base - 2 * HOUR });
    expect(day.top.tvs).toBeNull();
    expect((await readTrends(db, "7d", base)).series.guests.filter((v) => v !== null)).toEqual([80, 20]);
  });
  it("knows the usual week in the hotel's own time", async () => {
    // 6 January 2031 is a Monday. 11:55 UTC is 22:55 in Sydney.
    const { hours } = await readWeek(db, "guests", "Australia/Sydney", base);
    expect(hours[22]).toBe(20); expect(hours[21]).toBe(80); expect(hours[11]).toBeNull();
  });
  it("reports one month in the hotel's own time, beside the month before", async () => {
    // Midnight on 1 January 2036 in Sydney is 13:00 UTC the day before.
    const midnight = Date.UTC(2035, 11, 31, 13), from = { at: { gte: new Date(midnight - 40 * DAY), lt: new Date(midnight + 40 * DAY) } };
    await saveSample(db, { guests: 5, tvs: 4, tvsUp: 2 }, midnight - STEP);
    await saveSample(db, { guests: 20, tvs: 4, tvsUp: 4 }, midnight);
    await saveSample(db, { guests: 40, mendedTv: 2, mendedCasting: 0 }, midnight + STEP);
    await saveSample(db, { mendedTv: 1 }, midnight + 2 * STEP);
    const r = await readMonth(db, HOTEL_READINGS, "2036-01", "Australia/Sydney", midnight + HOUR);
    expect(r).toMatchObject({ from: midnight, complete: false, now: { measured: 25, figures: { guests: 30, tvs: 100, mendedTv: 3, mendedCasting: 0, mendedNetwork: null } }, before: { figures: { guests: 5, tvs: 50 } }, peaks: { guests: { value: 40 }, casting: null } });
    expect(r.days).toHaveLength(31);
    expect([r.days[0].figures?.guests, r.days[1].figures]).toEqual([30, null]);
    await db.hotelSample.deleteMany({ where: from });
  });
  it("reads a full year quickly", async () => {
    await db.$executeRawUnsafe(`INSERT INTO "HotelSample" ("at","values") SELECT t, array_fill(1::real, ARRAY[${METRICS.length}]) FROM generate_series($1::timestamp - interval '365 days', $1::timestamp - interval '1 day', interval '5 minutes') t ON CONFLICT DO NOTHING`, new Date(base));
    const from = performance.now(), year = await readTrends(db, "1y", base);
    expect(year.times.length).toBeGreaterThan(363); expect(performance.now() - from).toBeLessThan(3000);
  }, 30_000);
  it("adds up hotels on the hub, only those a person may see", async () => {
    const now = Date.now(), hour = Math.floor(now / HOUR) * HOUR;
    for (const [i, id] of hotels.entries()) await db.fleetHotel.create({ data: { id, name: id, region: "Trend " + i } });
    await saveUsage(db, "trend-a", { at: hour + 1000, values: { guests: 10, tvs: 4, mendedCasting: 2 } }, { score: 90, delay: null }, false);
    await saveUsage(db, "trend-a", { at: hour + 2000, values: { guests: 12, tvs: 4, rating: 90, mendedCasting: 1 } }, { score: 80, delay: 20 }, false);
    await saveUsage(db, "trend-a", { at: hour + 1500, values: { guests: 1 } }, { score: 1, delay: 1 }, false);
    await saveUsage(db, "trend-b", { at: hour + 1000, values: { guests: 5, rating: 50, mendedCasting: 4 } }, { score: 60, delay: 40 }, true);
    await saveUsage(db, "trend-b", { at: now - 110 * DAY, values: { guests: 5 } }, { score: 60, delay: 40 }, true);
    let who: object = {};
    const { app } = await buildTestApp((a) => registerFleetTrends(a, db, async (req) => { req.account = { role: "VIEWER", fleetGroups: [], fleetSites: hotels, fleetBrands: [], fleetRegions: [], fleetUnits: [], ...who } as never; }));
    const last = async (q = "") => { const b = (await app.inject("/api/fleet/trends?range=24h" + q)).json(); return [b.hotels.at(-1), b.series.guests.at(-1), b.series.score.at(-1), b.series.delay.at(-1), b.series.tvs.at(-1), b.series.casting.at(-1)]; };
    expect(await last()).toEqual([2, 17, 70, 30, 4, null]);
    expect(await last("&site=trend-b")).toEqual([1, 5, 60, 40, null, null]);
    // Ratings are averaged. Two hotels never add up to 140 out of 100.
    expect((await app.inject("/api/fleet/trends?range=24h")).json().series.rating.at(-1)).toBe(70);
    const month = async (q = "") => (await app.inject("/api/fleet/month?month=" + new Date(hour).toISOString().slice(0, 7) + q)).json();
    const both = await month();
    expect(both).toMatchObject({ hotels: 2, now: { figures: { guests: 17, score: 70, rating: 70, threats: null, mendedCasting: 7 } }, peaks: { guests: { value: 17, at: hour } } });
    expect(both.worst.map((h: { id: string; score: number }) => [h.id, h.score])).toEqual([["trend-b", 60], ["trend-a", 80]]);
    expect(await month("&site=trend-b")).toMatchObject({ hotels: 1, name: "trend-b", worst: [], now: { figures: { guests: 5 } } });
    expect((await month("&zone=Mars/Base")).statusCode).toBe(400);
    who = { fleetSites: ["trend-a"] };
    expect(await month("&site=trend-b")).toMatchObject({ statusCode: 404 });
    expect(await last()).toEqual([1, 12, 80, 20, 4, null]);
    const lines = (await app.inject("/api/fleet/trends/hotels?metric=guests&ids=trend-a,trend-b")).json();
    expect(Object.keys(lines)).toEqual(["trend-a"]); expect(lines["trend-a"].at(-1)).toBe(12);
    expect((await app.inject("/api/fleet/trends?range=5y")).statusCode).toBe(400);
    await pruneUsage(db, now);
    expect(await db.fleetSample.count({ where: { hotelId: "trend-b" } })).toBe(1);
  });
  it("tells the hub which apps receivers opened, by the names it knows", async () => {
    const day = new Date().toISOString().slice(0, 10), s = await castingSample(db, Date.now(), [{ day, apps: { YouTube: [3, 60], "Screen mirroring": [1, 5], "Local TV": [2, 9], Plex: [1, 1] } }]);
    expect(s.broker).toBe(true); expect(s.days.at(-1)!.apps).toEqual({ YouTube: 3, Mirroring: 1, Other: 3 });
  });
});
