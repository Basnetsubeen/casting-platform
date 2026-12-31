import { expect, it } from "vitest";
import { Experience } from "../src/alerts/experience.js";
import { report } from "../src/fleet/report.js";
import { compareJourneys, journeySearch } from "../src/fleet/journeys.js";

const now = Date.now();
const sample = () => ({ services: [], conditions: [], skipped: [], events: [], recovery: "active" as const });
const rooms = [{ number: "201", active: true, tablet: null, requests: 0 }];

it("attributes only verified automatic recoveries to known rooms, omitting secrets and abandoned attempts", async () => {
  const meter = new Experience(() => now);
  meter.begin("iptv", "private-ticket", undefined, "201");
  await meter.retry("iptv", async () => true);
  meter.markRetried("iptv", "private-ticket");
  meter.begin("cast", "other", undefined, "404");
  meter.finish("cast", "other", false);
  meter.report(sample());
  expect(meter.fleet(rooms)?.paths.find((p) => p.id === "iptv")?.recovered).toBe(0);
  meter.finish("iptv", "private-ticket");
  meter.finish("iptv", "private-ticket");
  meter.report(sample());
  const journeys = meter.fleet(rooms)!;
  expect(journeys.events).toContainEqual({ path: "iptv", room: "201", at: now, result: "recovered" });
  expect(journeys.events).toContainEqual({ path: "cast", room: null, at: now, result: "failed" });
  // Match the room string. Epoch milliseconds can also contain the digits 404.
  expect(JSON.stringify(journeys)).not.toMatch(/private-ticket|"404"|other/);
  const data = {
    version: 1,
    rooms,
    devices: [],
    controls: [],
    captured: new Date(now).toISOString(),
    journeys,
  };
  expect(report.safeParse(data).success).toBe(true);
  const corrupt = (extra: object) =>
    report.safeParse({ ...data, journeys: { ...journeys, events: [{ ...journeys.events[0], ...extra }] } })
      .success;
  expect(corrupt({ room: "101" })).toBe(false);
  expect(corrupt({ guest: "never" })).toBe(false);
  expect(corrupt({ at: now + 30000 })).toBe(false);
  expect(meter.fleet([])?.events.every((e) => e.room === null)).toBe(true);
});
it("compares complete hotel samples without adding repeated heartbeats or counting stale results", () => {
  const meter = new Experience(() => now);
  meter.begin("wifi", "w");
  meter.finish("wifi", "w", false);
  meter.report(sample());
  const { events, ...summary } = meter.fleet(rooms)!;
  const item = { id: "live", name: "Hotel", brand: null, region: "West", received: new Date(now), summary };
  const rows = [
    item,
    { ...item, id: "expired", received: new Date(now - 181000) },
    { ...item, id: "fixture", summary: { ...summary, simulated: true } },
  ];
  const query = (q: object) => compareJourneys(rows, journeySearch.parse(q), now);
  expect(query({ source: "live" })).toMatchObject({ total: 1, failed: 1 });
  expect(query({ filter: "missing" })).toMatchObject({ total: 1, failed: 0 });
  expect(query({ service: "iptv", filter: "failed" }).total).toBe(0);
  expect(query({ service: "wifi", filter: "failed" })).toMatchObject({ total: 2, failed: 2 });
});

import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { registerFleet } from "../src/fleet/routes.js";
import { buildTestApp, bearer } from "./helpers.js";
const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)(
  "negotiates, replaces, restricts and expires hotel evidence through authenticated reports",
  async () => {
    expect(new URL(url!).hostname).toBe("127.0.0.1");
    expect(new URL(url!).pathname).toBe("/fleet_scope_test");
    const db = new PrismaClient({ datasourceUrl: url });
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
    const headers = bearer((await tokenFor("ADMINISTRATOR")).token);
    const id = randomUUID(),
      base = "/api/fleet/journeys";
    try {
      const created = await app.inject({
        method: "POST",
        url: "/api/fleet/hotels",
        headers,
        payload: { id, name: "Local", region: "East" },
      });
      const meter = new Experience();
      meter.begin("room", "lamp", undefined, "201");
      meter.markRetried("room", "lamp");
      meter.finish("room", "lamp");
      meter.report(sample());
      const journeys = meter.fleet(rooms)!;
      let at = Date.now();
      const send = (data?: object) =>
        app.inject({
          method: "POST",
          url: "/api/fleet/report/" + id,
          headers: bearer(created.json().key),
          payload: {
            version: 1,
            captured: new Date(++at).toISOString(),
            rooms,
            devices: [],
            controls: [],
            journeys: data,
          },
        });
      expect((await send()).headers["x-fleet-journeys"]).toBe("1");
      expect((await send(journeys)).statusCode).toBe(204);
      expect((await send(journeys)).statusCode).toBe(204);
      const get = () => app.inject({ url: base + "/" + id, headers });
      expect((await get()).json().sample.events).toMatchObject([{ room: "201", result: "recovered" }]);
      expect((await app.inject({ url: base + "?q=" + id, headers })).json()).toMatchObject({
        recovered: 1,
        total: 1,
      });
      expect((await app.inject({ url: "/api/fleet/hotels/" + id, headers })).body).not.toMatch(
        /journeyEvents|journeys/,
      );
      expect((await app.inject({ url: base + "/" + id })).statusCode).toBe(401);
      expect(
        (await app.inject({ url: base, headers: bearer((await tokenFor("CONTENT_EDITOR")).token) }))
          .statusCode,
      ).toBe(403);
      await db.fleetHotel.update({ where: { id }, data: { received: new Date(at - 200000) } });
      expect((await get()).json().sample).toBeNull();
      await send();
      expect((await get()).json().sample).toBeNull();
      await send(journeys);
      await db.fleetHotel.update({ where: { id }, data: { keyHash: null } });
      expect((await get()).json().sample).toBeNull();
    } finally {
      await db.fleetHotel.deleteMany({ where: { id } });
      await app.close();
      await db.$disconnect();
    }
  },
);

it("filters expired receipts separately from superseded requests and bounds the event count", () => {
  let at=now-62000;
  const x=new Experience(()=>at);
  x.begin("room","private",undefined,"201");
  x.begin("room","private",undefined,"201");
  at=now;
  x.report(sample());
  const result=x.fleet(rooms)!;
  const {events,...summary}=result;
  const item={id:"site",name:"Test",brand:null,region:"",received:new Date(now),summary};
  const found=compareJourneys([item],journeySearch.parse({filter:"timedOut"}),now);
  expect(found.rows[0]).toMatchObject({timedOut:1,unconfirmed:2,failed:0});
  const timeout=result.events.find(e=>e.result==="timedOut")!;
  expect(timeout.room).toBe("201");
  const data={version:1,rooms,devices:[],controls:[],captured:new Date(now).toISOString(),journeys:result};
  expect(report.safeParse(data).success).toBe(true);
  expect(report.safeParse({...data,journeys:{...result,events:[timeout,timeout]}}).success).toBe(false);
});
