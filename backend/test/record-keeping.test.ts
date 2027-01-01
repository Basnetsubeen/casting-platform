import { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { registerRecordKeeping } from "../src/record-keeping.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL, DAY = 86_400_000;
it.skipIf(!url)("forgets guests and old changes once a day, and keeps what still counts", async () => {
  expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
  const db = new PrismaClient({ datasourceUrl: url }), tag = "keep" + Date.now().toString(36), ago = (days: number) => new Date(now - days * DAY);
  let now = Date.now(), round!: ReturnType<typeof registerRecordKeeping>;
  const { app, tokenFor } = await buildTestApp((a) => { round = registerRecordKeeping(a, db, () => now); });
  const admin = bearer((await tokenFor("ADMINISTRATOR")).token), viewer = bearer((await tokenFor("VIEWER")).token), path = "/api/ops/record-keeping";
  const put = (payload: object, headers = admin) => app.inject({ method: "PUT", url: path, headers, payload });
  try {
    await db.siteConfig.deleteMany({ where: { id: "record-keeping" } });
    const plan = await db.wifiPlan.create({ data: { name: tag, downKbps: 1000, upKbps: 1000, maxDevices: 2, durationMinutes: 60 } });
    const code = (more: object) => db.wifiCode.create({ data: { code: tag + Math.random().toString(36).slice(2, 8), kind: "SHARED", planId: plan.id, createdBy: tag, ...more } as never });
    const limited = await code({ maxUses: 5 }), over = await code({ maxUses: 5, revokedAt: ago(390) }), open = await code({});
    const visit = (name: string, days: number, more: object = {}) => db.wifiSession.create({ data: { id: tag + name, mac: "02:00:00:00:00:01", ip: "10.0.0.2", method: "CODE", planId: plan.id, downKbps: 1, upKbps: 1, startedAt: ago(days + 1), expiresAt: ago(days), endedAt: ago(days), ...more } as never });
    await visit("old", 400); await visit("new", 300); await visit("counts", 400, { codeId: limited.id }); await visit("over", 400, { codeId: over.id }); await visit("open", 400, { codeId: open.id }); await visit("running", 400, { endedAt: null });
    // More than one batch.
    await db.auditEvent.createMany({ data: Array.from({ length: 5001 }, (_, i) => ({ at: ago(800), username: tag, method: "PUT", route: "/x" + i, status: 200 })) });
    await db.auditEvent.create({ data: { at: ago(700), username: tag, method: "PUT", route: "/newer", status: 200 } });
    const visits = async () => (await db.wifiSession.findMany({ where: { id: { startsWith: tag } } })).map((s) => s.id.slice(tag.length)).sort();

    // Nothing goes on the day it starts.
    expect(await round()).toBeNull();
    expect(await visits()).toHaveLength(6);
    now += DAY;
    await round();
    expect(await visits()).toEqual(["counts", "new", "running"]);
    expect(await db.auditEvent.count({ where: { username: tag } })).toBe(1);
    expect((await db.auditEvent.findFirst({ where: { username: "Aurora" }, orderBy: { at: "desc" } }))?.target).toMatch(/^Cleared \d+ guest and 5001 staff records/);
    expect(await round()).toBeNull();

    expect((await app.inject({ url: path, headers: viewer })).json()).toMatchObject({ guests: 365, staff: 730 });
    expect((await app.inject({ url: path })).statusCode).toBe(401);
    expect((await put({ guests: 90, staff: 365 }, viewer)).statusCode).toBe(403);
    for (const bad of [{ guests: 0, staff: 365 }, { guests: 89, staff: 365 }, { guests: 90 }, { guests: 90, staff: 9999 }, { guests: 90, staff: 365, more: 1 }]) expect((await put(bad)).statusCode, JSON.stringify(bad)).toBe(400);
    expect((await put({ guests: 90, staff: 365 })).statusCode).toBe(200);
    // Shortened just now, so there is still time to put it right.
    await round();
    expect(await visits()).toContain("new");
    now += DAY;
    await round();
    expect(await visits()).toEqual(["counts", "running"]);
  } finally {
    await db.wifiSession.deleteMany({ where: { id: { startsWith: tag } } }); await db.wifiCode.deleteMany({ where: { code: { startsWith: tag } } }); await db.wifiPlan.deleteMany({ where: { name: tag } });
    await db.auditEvent.deleteMany({ where: { username: { in: [tag, "Aurora"] } } }); await db.siteConfig.deleteMany({ where: { id: "record-keeping" } });
    await app.close(); await db.$disconnect();
  }
}, 30_000);
