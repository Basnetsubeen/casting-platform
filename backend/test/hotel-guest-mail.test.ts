import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { smtp, type Send } from "../src/alerts/email.js";
import { registerFleet } from "../src/fleet/routes.js";
import { guestDrops, review } from "../src/fleet/automation.js";
import { defaultRules, hotelRules, nextReport, hotelPlan } from "../src/fleet/guest-policy.js";
import { deliverGuest, scheduleReports, pruneMail } from "../src/fleet/guest-mail.js";
import { saveHours } from "../src/fleet/history.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL;
const rules = {
  ...defaultRules,
  delay: 2,
  urgent: 25,
  delivery: "hotel" as const,
  primary: ["desk@example.test"],
  escalation: ["duty@example.test"],
  teams: { iptv: ["tv@example.test"] },
  report: {
    ...defaultRules.report,
    frequency: "daily" as const,
    zone: "Australia/Sydney",
    recipients: ["lead@example.test", "manager@example.test"],
  },
};
it("validates destinations, team names, intervals, zones and schedules", () => {
  expect(hotelRules.parse(rules)).toEqual(rules);
  for (const change of [
    { failurePercent: 0 },
    { delay: -2 },
    { escalation: [] },
    { primary: ["a@example.test", "A@example.test"] },
    { teams: { other: [] } },
    { report: { ...rules.report, time: "44:00" } },
    { report: { ...rules.report, zone: "Bad/Zone" } },
    { report: { ...rules.report, recipients: [] } },
  ])
    expect(hotelRules.safeParse({ ...rules, ...change }).success).toBe(false);
});
it.skipIf(!url)(
  "routes one hotel over loopback SMTP, escalates once, cancels acknowledged alerts and sends scheduled summaries",
  async () => {
    expect(new URL(url!).hostname).toBe("127.0.0.1");
    expect(new URL(url!).pathname).toBe("/fleet_scope_test");
    const db = new PrismaClient({ datasourceUrl: url });
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
    const admin = bearer((await tokenFor("ADMINISTRATOR")).token),
      viewer = bearer((await tokenFor("VIEWER")).token);
    const id = randomUUID(),
      other = randomUUID(),
      path = "/api/fleet/guest-settings/";
    const save = (site: string, version: number, settings: object, headers = admin) =>
      app.inject({ method: "POST", url: path + site, headers, payload: { version, settings } });
    const received: string[] = [];
    const server = createServer((socket) => {
      let body = false,
        data = "";
      socket.write("220 local\r\n");
      socket.on("error", () => {});
      socket.on("data", (chunk) => {
        const str = chunk.toString();
        if (body) {
          data += str;
          if (data.endsWith("\r\n.\r\n")) {
            received.push(data);
            body = false;
            socket.write("250 accepted\r\n");
          }
          return;
        }
        if (/^DATA/i.test(str)) {
          body = true;
          socket.write("354 go\r\n");
        } else if (/^QUIT/i.test(str)) socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const env = {
      FLEET_SMTP_HOST: "127.0.0.1",
      FLEET_SMTP_PORT: String((server.address() as { port: number }).port),
      FLEET_SMTP_FROM: "fleet@example.test",
    };
    const sent: { to: string; message: string }[] = [];
    let reject = true;
    const local: Send = async (s, m) => {
      expect(s.recipients).toHaveLength(1);
      expect(s.security).toBe("starttls");
      if (s.recipients[0] === "lead@example.test" && reject) {
        reject = false;
        return s.recipients;
      }
      sent.push({ to: s.recipients[0], message: m.text });
      // Only the isolated test socket is plaintext. The production sender requires TLS.
      return smtp({ ...s, security: "none" }, m);
    };
    const run = (time: number) => deliverGuest(db, true, local, env, new Date(time));
    const at = Date.now();
    const sample = (time: number, failed = 4, service = "iptv") => ({
      at: time,
      retryEnabled: true,
      paths: [
        {
          id: service as "iptv",
          confirmed: 96,
          failed,
          unconfirmed: 0,
          pending: 0,
          slow: 0,
          recovered: 0,
          retried: 0,
          restored: 0,
          p95: 111,
        },
      ],
    });
    const beat = async (time: number, service = "iptv") => {
      const current = sample(time, 4, service);
      await db.fleetHotel.update({
        where: { id },
        data: { received: new Date(time), healthReport: { journeys: current } },
      });
      await db.$transaction((tx) =>
        guestDrops(tx, id, sample(time - 60000, 4, service), current, new Date(time)),
      );
    };
    try {
      await db.fleetHotel.createMany({
        data: [id, other].map((site) => ({
          id: site,
          name: site === id ? "Harbour <A>" : "Different property",
          region: "East",
          keyHash: "test",
          healthSimulated: site === other,
        })),
      });
      expect((await app.inject({ url: path + id, headers: viewer })).statusCode).toBe(403);
      expect((await save(id, 0, rules, viewer)).statusCode).toBe(403);
      expect((await save(id, 0, { ...rules, minimumFailures: 0 })).statusCode).toBe(400);
      const settings = { ...rules, failurePercent: 4 };
      const res = await save(id, 0, settings);
      expect(res.statusCode, res.body).toBe(200);
      expect((await save(id, 0, settings)).statusCode).toBe(409);
      expect((await hotelPlan(db, other)).version).toBe(0);
      expect((await save(other, 0, { ...rules, failurePercent: 6 })).statusCode).toBe(200);
      const dst = new Date("2026-10-02T22:01:00Z");
      expect(await nextReport(db, rules.report, dst)).toEqual(new Date("2026-10-03T21:00:00Z"));
      expect(await nextReport(db, { ...rules.report, frequency: "weekly" }, dst)).toEqual(
        new Date("2026-10-04T21:00:00Z"),
      );
      await db.$transaction((tx) => guestDrops(tx, other, sample(at - 60000), sample(at), new Date(at)));
      expect(await db.fleetIncident.count({ where: { hotelId: other } })).toBe(0);
      await beat(at);
      await beat(at);
      await Promise.all([run(at), run(at)]);
      expect(sent.map((m) => m.to)).toEqual(["tv@example.test"]);
      const tick = (t: number) => db.$transaction((tx) => review(tx, id, new Date(t)));
      await tick(at + 61000);
      await run(at + 61000);
      expect(received.length).toBe(1);
      await tick(at + 125000);
      await tick(at + 126000);
      await run(at + 126000);
      expect(sent[1].to).toBe("duty@example.test");
      await beat(at + 130000, "wifi");
      const i = await db.fleetIncident.findFirstOrThrow({ where: { hotelId: id, service: "guest-wifi" } });
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/fleet/automation/" + i.id + "/ack",
            headers: admin,
            payload: { urgent: false },
          })
        ).statusCode,
      ).toBe(204);
      await tick(at + 255000);
      await run(at + 255000);
      expect(sent).toHaveLength(2);
      const due = +new Date(res.json().nextReport);
      const hour = Math.floor(due / 3600000) * 3600000 - 3600000;
      for (const sim of [true, false])
        await saveHours(db, id, sim, {
          run: randomUUID(),
          rows: [
            {
              service: "wifi",
              hour,
              confirmed: sim ? 999 : 42,
              failed: 2,
              recovered: 1,
              slow: 0,
              unconfirmed: 1,
            },
          ],
        });
      await Promise.all([scheduleReports(db, new Date(due)), scheduleReports(db, new Date(due))]);
      await run(due);
      await run(due + 181000);
      await run(due + 500000);
      expect(received).toHaveLength(4);
      expect(sent.map((m) => m.to)).toEqual([
        "tv@example.test",
        "duty@example.test",
        "manager@example.test",
        "lead@example.test",
      ]);
      expect(sent[3].message).toContain("42 confirmed");
      expect(sent[3].message).toContain("1/24 hours with measurements");
      expect(JSON.stringify(sent)).not.toMatch(/999 confirmed|Different property/);
      expect((await hotelPlan(db, id)).nextReport!.getTime()).toBeGreaterThan(due);
      const status = (await app.inject({ url: path + other, headers: admin })).json();
      expect(status.recent[0].state).toBe("suppressed");
      const audit = await db.auditEvent.findMany({ where: { target: { contains: id } } });
      expect(JSON.stringify(audit)).not.toContain("@example.test");
      await beat(at + 260000, "room");
      await save(id, 1, { ...settings, primary: ["replacement@example.test"] });
      await run(at + 260000);
      const preview = path + id + "/preview?frequency=daily&source=live";
      expect((await app.inject({ url: preview, headers: viewer })).statusCode).toBe(403);
      expect((await app.inject({ url: preview, headers: admin })).json().text).toContain("IPTV");
      await beat(at + 280000, "cast");
      await pruneMail(db, new Date(at + 4000000));
      const expired = await db.$queryRaw<{ state: string }[]>`SELECT state FROM "GuestDelivery"
        WHERE "hotelId"=${id} AND kind='opening' AND version=2`;
      expect(expired).toEqual([{ state: "expired" }]);
      expect(received).toHaveLength(4);
    } finally {
      server.close();
      await db.fleetIncident.deleteMany({ where: { hotelId: { in: [id, other] } } });
      await db.fleetHotel.deleteMany({ where: { id: { in: [id, other] } } });
      await app.close();
      await db.$disconnect();
    }
  },
  30000,
);
