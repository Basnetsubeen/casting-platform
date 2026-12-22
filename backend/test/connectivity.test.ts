import { it, expect } from "vitest";
import { PrismaClient } from "@prisma/client";
import { peak, registerConnectivity } from "../src/connectivity.js";
import { bearer, buildTestApp } from "./helpers.js";
import { checkCode } from "../src/wifi.js";

it("counts overlapping bookings once per instant and keeps independent upstream and downstream peaks", () => {
  expect(
    peak([
      { start: 1, end: 2, up: 3, down: 6 },
      { start: 2, end: 4, up: 6, down: 1 },
      { start: 1, end: 3, up: 1, down: 1 },
    ]),
  ).toEqual({ down: 7, up: 7 });
});
const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)(
  "plans event Wi-Fi, serializes competing bookings, reports without secrets and enforces roles",
  async () => {
    expect(new URL(url!).hostname).toBe("127.0.0.1");
    expect(new URL(url!).pathname).toBe("/fleet_scope_test");
    const db = new PrismaClient({ datasourceUrl: url });
    const { app, tokenFor } = await buildTestApp((a) => registerConnectivity(a, db));
    const auth = async (role: Parameters<typeof tokenFor>[0]) => bearer((await tokenFor(role)).token);
    const desk = await auth("FRONT_DESK"),
      it = await auth("IT_TECHNICIAN"),
      viewer = await auth("VIEWER");
    const base = "/api/wifi/connectivity";
    const plan = await db.wifiPlan.create({
      data: { name: "Function", downKbps: 10000, upKbps: 3000, durationMinutes: 60, maxDevices: 2 },
    });
    try {
      const start = new Date(Date.now() + 600000),
        end = new Date(+start + 3600000);
      const payload = {
        planId: plan.id,
        start: start.toISOString(),
        end: end.toISOString(),
        name: "Ballroom",
        seats: 10,
      };
      const post = (path: string, headers = desk) =>
        app.inject({ method: "POST", url: base + path, headers, payload });
      const set = (headers: typeof it) =>
        app.inject({ method: "PUT", url: base + "/budget", headers, payload: { down: 150, up: 33 } });
      expect((await app.inject({ url: base, headers: viewer })).statusCode).toBe(403);
      expect((await set(desk)).statusCode).toBe(403);
      expect((await set(it)).statusCode).toBe(200);
      expect((await post("/reserve", it)).statusCode).toBe(403);
      expect((await post("/preview")).json()).toMatchObject({ limit: 11, down: 100, up: 30 });
      const booked = await Promise.all([post("/reserve"), post("/reserve")]);
      expect(booked.map((r) => r.statusCode).sort()).toEqual([201, 409]);
      const code = booked.find((r) => r.statusCode === 201)!.json().code;
      const row = await db.wifiCode.findUniqueOrThrow({ where: { code } });
      expect(checkCode(row, plan, [], "m", new Date())).toMatchObject({ reason: "NOT_YET" });
      expect(checkCode(row, plan, [], "m", start)).toMatchObject({ ok: true });
      expect(checkCode(row, plan, [], "m", end)).toMatchObject({ reason: "EXPIRED" });
      expect((await post("/preview")).json()).toMatchObject({ limit: 1, overlap: 1 });
      const session = await db.wifiSession.create({
        data: {
          mac: "qa-device",
          ip: "192.0.2.1",
          planId: plan.id,
          codeId: row.id,
          method: "CODE",
          downKbps: 10000,
          upKbps: 3000,
          startedAt: new Date(Date.now() - 50000),
          expiresAt: end,
        },
      });
      const result = await app.inject({ url: base + "?days=7", headers: desk });
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json().series).toHaveLength(7);
      expect(
        result.json().series.reduce((n: number, d: { events: number }) => n + d.events, 0),
      ).toBeGreaterThanOrEqual(1);
      for (const value of [code, session.mac, session.ip]) expect(result.body).not.toContain(value);
      expect(await db.auditEvent.count({ where: { method: "RESERVE", target: { contains: row.id } } })).toBe(1);
    } finally {
      await db.wifiSession.deleteMany({ where: { planId: plan.id } });
      await db.wifiCode.deleteMany({ where: { planId: plan.id } });
      await db.wifiPlan.delete({ where: { id: plan.id } });
      await db.siteConfig.deleteMany({ where: { id: "event-bandwidth" } });
      await app.close();
      await db.$disconnect();
    }
  },
);
