import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { Experience } from "../src/alerts/experience.js";
import { hourly, pruneHours, saveHours, problem } from "../src/fleet/history.js";
import { registerFleet } from "../src/fleet/routes.js";
import { review, guestDrops } from "../src/fleet/automation.js";
import { buildTestApp, bearer } from "./helpers.js";

const H = 3600000;
const zero = { confirmed: 0, failed: 0, unconfirmed: 0, slow: 0, recovered: 0 };
it("counts once across hour rollover, late completions, automatic retries and report repeats", () => {
  let now = Date.UTC(2026, 10, 2, 12, 59, 59);
  const m = new Experience(() => now);
  const read = () => {
    m.report({ services: [], events: [], conditions: [], skipped: [], recovery: "active" });
    return m.history(now)!;
  };
  m.begin("wifi", "private", undefined, "secret-room");
  m.finish("wifi", "private", false);
  m.begin("iptv", "tune");
  m.markRetried("iptv", "tune");
  now += 10500;
  m.finish("iptv", "tune");
  const report = read();
  expect(read()).toEqual(report);
  expect(JSON.stringify(report)).not.toMatch(/private|secret-room|tune/);
  expect(report.rows).toMatchObject([
    { service: "wifi", failed: 1 },
    { service: "iptv", confirmed: 1, recovered: 1, slow: 1 },
  ]);
  expect(hourly.safeParse({ ...report, rows: [...report.rows, report.rows[0]] }).success).toBe(false);
  now += H;
  expect(read().rows).toHaveLength(1);
  expect(problem({ ...zero, failed: 2 })).toBeUndefined();
  expect(problem({ ...zero, confirmed: 20, slow: 5 })).toBe("slow");
});

const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)(
  "persists independent hourly totals, detects repeated drops, suppresses duplicates and verifies recovery",
  async () => {
    expect(new URL(url!).hostname).toBe("127.0.0.1");
    expect(new URL(url!).pathname).toBe("/fleet_scope_test");
    const db = new PrismaClient({ datasourceUrl: url });
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
    const id = randomUUID(),
      headers = bearer((await tokenFor("ADMINISTRATOR")).token);
    const base = "/api/fleet/guest-history?q=" + id;
    const read = async (query = "") => {
      const res = await app.inject({ url: base + query, headers });
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      return res.json();
    };
    try {
      const created = await app.inject({
        method: "POST",
        url: "/api/fleet/hotels",
        headers,
        payload: { id, name: "Testing", region: "East" },
      });
      const run = randomUUID();
      const now = Date.now(),
        hour = Math.floor(now / H) * H;
      let clock = now;
      const send = async (at: number, failed: number, invalid = false) => {
        const p = {
          ...zero,
          id: "iptv",
          confirmed: 30,
          p95: 1000,
          pending: 0,
          failed,
          restored: 0,
          retried: 0,
        };
        const bucket = Math.floor(at / H) * H;
        return app.inject({
          url: "/api/fleet/report/" + id,
          method: "POST",
          headers: bearer(created.json().key),
          payload: {
            version: 1,
            rooms: [],
            controls: [],
            devices: [],
            captured: new Date(++clock).toISOString(),
            journeys: { at, paths: [p], events: [], simulated: true, retryEnabled: true },
            history: {
              run,
              rows: [
                { ...zero, service: "iptv", hour: invalid ? hour - H * 3 : bucket, confirmed: 30, failed: 4 },
              ],
            },
          },
        });
      };
      expect((await app.inject({ url: base })).statusCode).toBe(401);
      expect((await app.inject({ url: base + "&range=forever", headers })).statusCode).toBe(400);
      expect((await send(now - 75000, 4, true)).statusCode).toBe(400);
      expect((await send(now - 75000, 4)).headers["x-fleet-history"]).toBe("1");
      await send(now - 75000, 4);
      expect((await read("&alerts=open")).total).toBe(0);
      await send(now - 35000, 4);
      await send(now - 500, 4);
      const live = await read("&source=live");
      expect(live.total).toBe(0);
      const current = (await read("&alerts=open")).rows[0];
      expect(current.notices).toHaveLength(1);
      expect(current.notices[0].service).toBe("guest-iptv");
      expect(current.current.failed).toBe(
        Math.floor((now - 75000) / H) === Math.floor((now - 500) / H) ? 4 : 8,
      );
      await saveHours(db, id, true, {
        run: randomUUID(),
        rows: [1, 2, 26, 1500].map((hours) => ({
          ...zero,
          service: "iptv",
          hour: hour - hours * H,
          confirmed: 12,
          failed: 5,
        })),
      });
      const row = (await read("&service=iptv")).rows[0];
      expect(row.points).toHaveLength(24);
      expect(row.issues[0].hours).toBeGreaterThanOrEqual(2);
      expect(row.prior).toMatchObject({ confirmed: 12, failed: 5 });
      expect((await read("&service=wifi")).total).toBe(0);
      expect((await read("&range=30d")).rows[0].points).toHaveLength(30);
      expect(await pruneHours(db, now)).toBeGreaterThanOrEqual(1);
      const tick = (t: number) => db.$transaction((tx) => review(tx, id, new Date(t)));
      await tick(now + 190000);
      expect((await read("&alerts=open")).total).toBe(1);
      await send(now, 0);
      await tick(now);
      await tick(now + 45000);
      expect((await read("&alerts=open")).total).toBe(1);
      await db.fleetHotel.update({
        where: { id },
        data: {
          healthReport: {
            journeys: {
              at: now + 50000,
              simulated: true,
              retryEnabled: true,
              paths: [{ ...zero, id: "iptv", confirmed: 20, p95: 100, pending: 0, retried: 0, restored: 0 }],
            },
          },
        },
      });
      await tick(now + 50000);
      expect((await read("&alerts=open")).total).toBe(0);
      expect(await db.fleetIncident.findFirst({ where: { hotelId: id } })).toMatchObject({
        status: "Verified healthy",
        attempts: 0,
      });
      await saveHours(db, id, false, {
        run: randomUUID(),
        rows: [{ ...zero, service: "wifi", hour: hour - 2 * H, confirmed: 200 }],
      });
      const low = {
        at: now,
        retryEnabled: true,
        paths: [
          {
            ...zero,
            id: "wifi" as const,
            confirmed: 97,
            failed: 3,
            p95: 150,
            pending: 0,
            retried: 0,
            restored: 0,
          },
        ],
      };
      const silent = {...low,paths:[{...low.paths[0],id:"room" as const,confirmed:0,failed:0,p95:null,unconfirmed:4,timedOut:3}]};
      const sendSilent = (offset:number) => db.$transaction(tx=>guestDrops(tx,id,{...silent,at:now-offset},silent,new Date(now)));
      await sendSilent(1000);
      expect(await db.fleetIncident.count({where:{hotelId:id,service:"guest-room"}})).toBe(0);
      await sendSilent(50000);
      await sendSilent(50000);
      const tickets = await db.fleetIncident.findMany({where:{hotelId:id,service:"guest-room"}});
      expect(tickets).toHaveLength(1);
      expect(tickets[0]).toMatchObject({status:"Missing confirmations",attempts:0,escalated:null});
      const receipts = {run:randomUUID(),rows:[hour-H,hour-2*H].map(hour=>({...zero,service:"room" as const,hour,unconfirmed:4,timedOut:3}))};
      await saveHours(db,id,false,receipts);
      await saveHours(db,id,false,receipts);
      expect((await read("&service=room&source=live")).rows[0].issues).toContainEqual(expect.objectContaining({problem:"timeouts",hours:2}));
      await db.fleetIncident.deleteMany({where:{hotelId:id,service:"guest-room"}});
      const prior = { ...low, at: now - 50000 };
      await db.$transaction((tx) =>
        guestDrops(tx, id, { ...prior, simulated: true }, { ...low, simulated: true }, new Date(now)),
      );
      expect((await read("&alerts=open")).total).toBe(0);
      await db.$transaction((tx) => guestDrops(tx, id, prior, low, new Date(now)));
      expect((await read("&alerts=open&source=live")).rows[0].notices[0].reason).toContain("2 pp");
      await db.fleetHotel.update({ where: { id }, data: { keyHash: null } });
      expect((await read()).total).toBe(0);
    } finally {
      await db.fleetIncident.deleteMany({ where: { hotelId: id } });
      await db.fleetHotel.deleteMany({ where: { id } });
      await app.close();
      await db.$disconnect();
    }
  },
);
