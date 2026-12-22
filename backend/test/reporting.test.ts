import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { registerFleet } from "../src/fleet/routes.js";
import { sweep } from "../src/fleet/automation.js";
import { defaultRules, hotelRules, reportingService, reportContent } from "../src/fleet/guest-policy.js";
import { deliverGuest } from "../src/fleet/guest-mail.js";
import { dispatch, enqueue } from "../src/fleet/notifications.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL;
it("supports previous hotel policies and validates the grace period", () => {
  const { silenceMinutes, ...previous } = defaultRules;
  expect(hotelRules.parse(previous).silenceMinutes).toBe(5);
  for (const value of [-1, 1, 2, 4.2, 1441])
    expect(hotelRules.safeParse({ ...previous, silenceMinutes: value }).success).toBe(false);
});

it.skipIf(!url)(
  "detects a silent hub connection without any journeys, routes once and verifies real recovery",
  async () => {
    expect(new URL(url!).hostname).toBe("127.0.0.1");
    expect(new URL(url!).pathname).toBe("/fleet_scope_test");
    const db = new PrismaClient({ datasourceUrl: url });
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
    const admin = bearer((await tokenFor("ADMINISTRATOR")).token),
      viewer = bearer((await tokenFor("VIEWER")).token);
    const id = randomUUID(),
      sim = randomUUID(),
      waiting = randomUUID(),
      disabled = randomUUID(),
      revoked = randomUUID(),
      fallback = randomUUID();
    const hotels = [id, sim, waiting, disabled, revoked, fallback];
    const start = Date.now(),
      at = (seconds: number) => new Date(start + seconds * 1000);
    const check = (seconds: number) => sweep(db, at(seconds));
    const signal = (t: number) => db.fleetHotel.update({ where: { id }, data: { received: at(t) } });
    const current = () =>
      db.fleetIncident.findFirstOrThrow({
        where: { hotelId: id, service: reportingService },
        orderBy: { opened: "desc" },
      });
    const count = () => db.fleetIncident.count({ where: { hotelId: { in: hotels } } });
    const path = "/api/fleet/automation";
    const save = (site: string, silenceMinutes: number, version = 0) =>
      app.inject({
        method: "POST",
        headers: admin,
        url: "/api/fleet/guest-settings/" + site,
        payload: {
          version,
          settings: {
            ...defaultRules,
            delay: 2,
            silenceMinutes,
            delivery: "hotel",
            primary: ["desk@example.test"],
            teams: { reporting: ["network@example.test"] },
            escalation: ["duty@example.test"],
          },
        },
      });
    const env = {
      FLEET_SMTP_HOST: "127.0.0.1",
      FLEET_SMTP_PORT: "587",
      FLEET_SMTP_FROM: "fleet@example.test",
      FLEET_ALERT_TO: "staff@example.test",
      FLEET_URGENT_TO: "lead@example.test",
    };
    const sent: string[] = [];
    const mail = (t: number) =>
      deliverGuest(
        db,
        true,
        async (s, m) => {
          sent.push(s.recipients.join() + " " + m.subject);
          return [];
        },
        env,
        at(t),
      );
    try {
      await db.fleetHotel.createMany({
        data: hotels.map((site) => ({
          id: site,
          name: "North",
          region: "Test",
          keyHash: site === revoked ? null : "test",
          received: site === waiting ? null : at(0),
          healthSimulated: site === sim,
        })),
      });
      for (const site of [id, sim, disabled])
        expect((await save(site, site === disabled ? 0 : 4)).statusCode).toBe(200);
      await sweep(db, at(240), false);
      expect(await count()).toBe(0);
      await check(239);
      expect(await count()).toBe(0);
      await Promise.all([check(240), check(240)]);
      expect(await count()).toBe(2);
      expect(await current()).toMatchObject({
        status: "Reporting interrupted",
        attempts: 0,
        taskId: null,
        escalated: null,
      });
      const query = path + "?view=reporting";
      expect((await app.inject({ url: query, headers: viewer })).statusCode).toBe(403);
      const result = await app.inject({ url: query, headers: admin });
      expect(result.json().rows.some((row: { hotelId: string }) => row.hotelId === id)).toBe(true);
      await mail(241);
      expect(sent).toEqual(["network@example.test [North] Fleet alert · Hotel reporting"]);
      await check(300);
      expect(await count()).toBe(3);
      expect(await db.fleetIncident.count({ where: { hotelId: fallback } })).toBe(1);
      await Promise.all([check(360), check(360)]);
      await mail(361);
      await check(362);
      await mail(363);
      expect(sent[1]).toBe("duty@example.test [North] Escalation · Hotel reporting");
      expect(sent).toHaveLength(2);
      await signal(370);
      await check(370);
      await check(440);
      expect(await current()).toMatchObject({ closed: null, status: "Confirming recovery" });
      await check(551);
      expect((await current()).goodAt).toBeNull();
      await signal(560);
      await check(560);
      await signal(589);
      await check(588);
      expect((await current()).goodAt).toEqual(at(560));
      await check(589);
      expect((await current()).closed).toBeNull();
      await signal(590);
      await check(590);
      expect(await current()).toMatchObject({ closed: at(590), slot: null, status: "Reporting restored" });
      expect(await reportContent(db, id, false, at(5400), false)).toContain("1 recorded");
      expect(await reportContent(db, id, true, at(5400), false)).toContain("0 recorded");
      await check(830);
      const next = await current();
      expect(next.closed).toBeNull();
      // Both hotel mail and inherited digests must recheck a heartbeat that arrived between sweeps.
      await enqueue(db, next.id, false, false);
      await signal(831);
      await mail(832);
      await dispatch(
        db,
        async () => {
          sent.push("unexpected digest");
          return [];
        },
        env,
        at(832),
      );
      expect(sent).toHaveLength(2);
      expect((await db.fleetNotice.findFirstOrThrow({ where: { incidentId: next.id } })).state).toBe(
        "closed",
      );
      const ack = await app.inject({
        method: "POST",
        headers: admin,
        url: path + "/" + next.id + "/ack",
        payload: { urgent: false },
      });
      expect(ack.statusCode).toBe(204);
      await check(1100);
      expect((await current()).escalated).toBeNull();
      expect((await save(id, 0, 1)).statusCode).toBe(200);
      await check(1101);
      expect((await current()).status).toBe("Reporting alerts disabled");
      expect(
        (
          await app.inject({
            method: "POST",
            headers: admin,
            url: "/api/fleet/hotels/" + fallback + "/rotate",
          })
        ).statusCode,
      ).toBe(200);
      expect((await db.fleetIncident.findFirstOrThrow({ where: { hotelId: fallback } })).status).toBe(
        "Enrollment changed",
      );
      expect(
        await db.auditEvent.count({ where: { target: { contains: id + " · " + reportingService } } }),
      ).toBeGreaterThan(4);
    } finally {
      const incidents = await db.fleetIncident.findMany({
        where: { hotelId: { in: hotels } },
        select: { id: true },
      });
      await db.fleetNotice.deleteMany({ where: { incidentId: { in: incidents.map((i) => i.id) } } });
      await db.fleetIncident.deleteMany({ where: { hotelId: { in: hotels } } });
      await db.fleetHotel.deleteMany({ where: { id: { in: hotels } } });
      await app.close();
      await db.$disconnect();
    }
  },
  30000,
);
