import Fastify from "fastify";
import { afterAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { casting, castingSample, searchCasting, summarizeCasting, type Casting } from "../src/fleet/casting.js";
import { recordLaunch } from "../src/casting-insights.js";
import { report } from "../src/fleet/report.js";
import { startReporter } from "../src/fleet/reporter.js";
import { registerFleet } from "../src/fleet/routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const day = 86400000;
const now = Date.parse("2026-12-20T15:00:00Z");
const date = (ago: number) => new Date(now - ago * day).toISOString().slice(0, 10);
const blank = () => searchCasting.parse({});
const sample = (days: Casting["days"], more: Partial<Casting> = {}): Casting => ({
  at: now, broker: true, days, stays: { occupied: 0, cast: 0 }, ...more });
const hotel = (id: string, value: unknown, received: Date | null = new Date(now)) =>
  ({ id, name: "Hotel " + id, brand: null, region: "East", received, sample: value });
const used = (ago: number, starts: number, apps: Casting["days"][number]["apps"] = {}) =>
  ({ date: date(ago), starts, rooms: Math.min(starts, 5), apps });

describe("casting across hotels", () => {
  it("compares seven complete days with the seven before, and leaves today out", () => {
    const result = summarizeCasting([
      hotel("a", sample([used(0, 900), used(1, 10), used(7, 20), used(8, 7), used(14, 8)])),
      hotel("b", sample([used(3, 5)])),
    ], blank(), now);
    expect(result).toMatchObject({ week: 35, prior: 15, hotels: 2, reporting: 2 });
    expect(result.rows.find((r) => r.id === "a")).toMatchObject({ week: 30, prior: 15 });
    expect(result.days).toHaveLength(14);
    expect(result.days.at(-1)).toEqual({ date: date(1), starts: 10 });
    expect(result.days.find((d) => d.date === date(3))!.starts).toBe(5);
  });
  it("points out hotels where casting fell sharply or stopped, and ignores small numbers", () => {
    const result = summarizeCasting([
      hotel("busy", sample([used(2, 500), used(9, 490)])),
      hotel("fell", sample([used(2, 30), used(9, 100)])),
      hotel("stopped", sample([used(9, 40)])),
      hotel("small", sample([used(2, 1), used(9, 4)])),
      hotel("silent", undefined, new Date(now - 600000)),
      hotel("waiting", undefined, null),
    ], blank(), now);
    const flags = Object.fromEntries(result.rows.map((r) => [r.id, r.flag]));
    expect(flags).toEqual({ busy: null, fell: "falling", stopped: "unused", small: null, silent: "missing", waiting: "missing" });
    expect(result).toMatchObject({ falling: 1, unused: 1, missing: 2, hotels: 6, reporting: 4 });
    // Hotels to look at come first; missing data is never counted as no use.
    expect(result.rows.slice(0, 2).map((r) => r.id).sort()).toEqual(["fell", "stopped"]);
    expect(summarizeCasting([hotel("silent", undefined, null)], blank(), now)).toMatchObject({ unused: 0 });
  });
  it("ranks apps only from hotels that can tell which app started", () => {
    const result = summarizeCasting([
      hotel("a", sample([used(1, 9, { YouTube: 4, Netflix: 6 }), used(9, 9, { Spotify: 50 })])),
      hotel("b", sample([used(1, 9)], { broker: false })),
    ], blank(), now);
    expect(result.apps).toEqual([["Netflix", 6], ["YouTube", 4]]);
    expect(result.withApps).toBe(1);
    expect(result.rows.find((r) => r.id === "b")!.apps).toBeNull();
  });
  it("measures adoption only where stays are known", () => {
    const result = summarizeCasting([
      hotel("a", sample([], { stays: { occupied: 40, cast: 10 } })),
      hotel("b", sample([used(1, 3)], { stays: { occupied: 0, cast: 0 } })),
    ], blank(), now);
    expect(result.stays).toEqual({ occupied: 40, cast: 10, hotels: 1 });
    expect(result.rows.find((r) => r.id === "b")!.stays).toBeNull();
  });
  it("filters and pages without changing the totals", () => {
    const rows = Array.from({ length: 30 }, (_, i) => hotel("h" + i, sample([used(1, i + 1)])));
    const first = summarizeCasting(rows, blank(), now);
    expect(first.rows).toHaveLength(25);
    const falling = summarizeCasting(rows, searchCasting.parse({ filter: "falling" }), now);
    expect(falling).toMatchObject({ total: 0, week: first.week });
  });
  it("accepts only counts, never a room, guest or unknown app", () => {
    const ok = sample([used(1, 3, { YouTube: 1 })]);
    expect(casting.safeParse(ok).success).toBe(true);
    expect(casting.safeParse({ ...ok, room: "101" }).success).toBe(false);
    expect(casting.safeParse({ ...ok, days: [{ ...ok.days[0], apps: { "Guest app": 1 } }] }).success).toBe(false);
    expect(casting.safeParse({ ...ok, stays: { occupied: 2, cast: 3 } }).success).toBe(false);
    expect(casting.safeParse({ ...ok, days: [ok.days[0], ok.days[0]] }).success).toBe(false);
    const base = { version: 1, captured: new Date(now).toISOString(), rooms: [], devices: [], controls: [] };
    expect(report.safeParse({ ...base, casting: ok }).success).toBe(true);
    expect(report.safeParse(base).success).toBe(true);
  });
});

const url = process.env.FLEET_SCOPE_TEST_URL;
describe.skipIf(!url)("casting with a database", () => {
  const db = new PrismaClient({ datasourceUrl: url });
  afterAll(() => db.$disconnect());
  it("takes the report from a hotel and shows it only to staff of that hotel's hub", async () => {
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
    const headers = bearer((await tokenFor("ADMINISTRATOR")).token);
    const id = "casting-" + Date.now();
    try {
      const { key } = (await app.inject({ method: "POST", url: "/api/fleet/hotels", headers,
        payload: { id, name: "Casting", region: "East" } })).json();
      const at = Date.now();
      const sent = await app.inject({ method: "POST", url: "/api/fleet/report/" + id, headers: bearer(key), payload: {
        version: 1, captured: new Date(at).toISOString(), rooms: [], devices: [], controls: [],
        casting: { at, broker: false, stays: { occupied: 4, cast: 1 }, days: [
          { date: new Date(at - day).toISOString().slice(0, 10), starts: 6, rooms: 3, apps: {} }] } } });
      expect(sent.statusCode).toBe(204);
      expect(sent.headers["x-fleet-casting"]).toBe("1");
      const url = "/api/fleet/casting?q=" + id;
      expect((await app.inject({ url, headers })).json()).toMatchObject({ hotels: 1, week: 6, stays: { occupied: 4, cast: 1 } });
      expect((await app.inject({ url })).statusCode).toBe(401);
      expect((await app.inject({ url, headers: bearer((await tokenFor("CONTENT_EDITOR")).token) })).statusCode).toBe(403);
      expect((await app.inject({ url: "/api/fleet/hotels/" + id, headers })).json().healthReport ?? {}).not.toHaveProperty("casting");
    } finally {
      await db.fleetHotel.deleteMany({ where: { id } });
      await app.close();
    }
  });
  it("sends casting only to a hub that asks, and never loses the rest of the report over a bad count", async () => {
    const reports: any[] = [];
    const hub = Fastify();
    hub.post("/api/fleet/report/:id", async (req, reply) => {
      reports.push(req.body);
      return reply.header("x-fleet-casting", "1").code(204).send();
    });
    const origin = await hub.listen({ host: "127.0.0.1", port: 0 });
    vi.stubEnv("FLEET_URL", origin); vi.stubEnv("FLEET_HOTEL_ID", "casting-reporter"); vi.stubEnv("FLEET_REPORT_KEY", "a".repeat(64));
    const wait = globalThis.setTimeout;
    const quick = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms = 0, ...rest: []) => wait(fn, ms > 10000 || ms === 0 ? 20 : ms, ...rest)) as typeof setTimeout);
    vi.spyOn(Math, "random").mockReturnValue(0);
    const run = async () => {
      const hotel = Fastify();
      startReporter(hotel, db, { socketPath: "/nonexistent" } as never, () => []);
      await hotel.ready();
      const from = reports.length;
      await vi.waitFor(() => expect(reports.length).toBeGreaterThan(from + 1), 5000);
      await hotel.close();
      return reports.slice(from);
    };
    const id = "tv-usage:" + (Math.floor(Date.now() / day) % 32);
    const kept = await db.siteConfig.findUnique({ where: { id } });
    try {
      const [first, second] = await run();
      expect(first.casting).toBeUndefined();
      expect(second.casting.days).toHaveLength(15);
      const payload = { day: new Date().toISOString().slice(0, 10), "app/Netflix": -1 };
      await db.siteConfig.upsert({ where: { id }, create: { id, payload }, update: { payload } });
      expect((await run())[1].casting).toBeUndefined();
    } finally {
      quick.mockRestore(); vi.restoreAllMocks(); vi.unstubAllEnvs();
      if (kept) await db.siteConfig.update({ where: { id }, data: { payload: kept.payload as object } });
      else await db.siteConfig.deleteMany({ where: { id } });
      await hub.close();
    }
  });
  it("counts a stay as casting only when this stay's guest paired", async () => {
    const mark = "cs" + Date.now();
    const at = Date.now();
    const room = (n: number, name: string | null, isActive = true) => db.room.create({ data: {
      roomNumber: mark + n, chromecastIp: "192.0.2.1", pairingCode: "1234", pairingCodeUntil: new Date(), guestDisplayName: name, isActive } });
    const pair = (r: { id: string }, stayId: string | null, status: "ACTIVE" | "TERMINATED" = "ACTIVE") => db.castSession.create({ data: {
      guestDeviceId: mark, guestSessionId: mark + Math.random(), roomId: r.id, stayId, status, expiresAt: new Date(at + day) } });
    const before = await castingSample(db, at);
    const [cast, turned, quiet, empty] = [await room(1, "A"), await room(2, "B"), await room(3, "C"), await room(4, null)];
    try {
      // Two phones and an ended session are still one casting stay.
      await pair(cast, cast.stayId); await pair(cast, cast.stayId, "TERMINATED");
      await pair(turned, "previous-stay"); await pair(turned, null);
      await pair(empty, empty.stayId);
      await recordLaunch(db, "app/Netflix", at); await recordLaunch(db, "menus", at);
      const after = await castingSample(db);
      expect(after.stays.occupied - before.stays.occupied).toBe(3);
      expect(after.stays.cast - before.stays.cast).toBe(1);
      const today = (s: Casting) => s.days.find((d) => d.date === new Date(at).toISOString().slice(0, 10));
      expect(today(after)!.starts - (today(before)?.starts ?? 0)).toBe(5);
      expect(today(after)!.apps.Netflix).toBe((today(before)?.apps.Netflix ?? 0) + 1);
      expect(casting.safeParse(after).success).toBe(true);
      expect(JSON.stringify(after)).not.toContain(mark);
    } finally {
      await db.room.deleteMany({ where: { id: { in: [cast, turned, quiet, empty].map((r) => r.id) } } });
    }
  });
});
