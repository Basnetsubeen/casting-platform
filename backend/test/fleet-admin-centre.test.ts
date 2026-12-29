import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerFleet } from "../src/fleet/routes.js";
import { checkSite } from "../src/fleet/admin-centre.js";
import { bearer, buildTestApp } from "./helpers.js";

const now = Date.now();
const security = { at: now, ssh: 0, login: 0, denied: 0, changed: 0, suspicious: 0, firewall: "drop" };
const defaults = { tv: true, radio: true, cast: true, version: 1 };
const settings = { enabled: true, tv: true, radio: true, cast: false, maxOverdue: 5 };
const tag = "review" + randomUUID().slice(0, 8),
  site = tag + "hotel",
  scope = tag + "unit";
const hotel = {
  id: site,
  name: tag,
  region: tag,
  units: [scope],
  received: new Date(now),
  accessRevision: 0,
  supportHeldAt: null,
  managerDown: false,
  healthSimulated: false,
  faults: 0,
  tablets: 20,
  overdue: 1,
  recoveryStatus: "verified",
};
const rule = { ...settings, cast: true, revision: 1, scope, updatedAt: new Date(now), updatedBy: tag };

it("fails closed on absent or stale evidence, and evaluates the exact overdue boundary", () => {
  const input = { ...hotel, security, defaults };
  expect(checkSite(input, rule, now)).toMatchObject({
    compliance: "aligned",
    checks: { firewall: true, integrity: true, verified: true, measured: true },
  });
  expect(checkSite({ ...input, overdue: 2 }, rule, now)).toMatchObject({
    compliance: "drift",
    correctable: false,
  });
  expect(checkSite(input, rule, now + 181000)).toMatchObject({
    compliance: "unknown",
    checks: { firewall: false, integrity: false, verified: false, measured: false },
  });
  expect(checkSite({ ...input, security: null }, rule, now).checks.integrity).toBe(false);
  expect(checkSite({ ...input, security: { ...security, at: now + 60000 } }, rule, now).checks.firewall).toBe(
    false,
  );
});

const url = process.env.FLEET_SCOPE_TEST_URL;
describe.skipIf(!url)("independent Fleet reviews", () => {
  const db = url ? new PrismaClient({ datasourceUrl: url }) : null!;
  const path = "/api/fleet/admin-centre",
    key = randomBytes(32).toString("hex");
  let ctx: Awaited<ReturnType<typeof buildTestApp>>, author: string, reviewer: string, authorId: string;
  const get = (token = author) =>
    ctx.app.inject({ method: "GET", url: path + "?q=" + tag, headers: bearer(token) });
  const post = (payload: object, token = author, id = "") =>
    ctx.app.inject({
      method: "POST",
      url: path + "/reviews" + (id ? "/" + id : ""),
      headers: bearer(token),
      payload,
    });
  const propose = (change: object) => post({ change, reason: "Ticket 12345" });
  const decide = (id: string, decision = "approve", token = reviewer) =>
    post({ decision, note: "Reviewed ticket" }, token, id);
  const baseline = { kind: "baseline", scope, revision: 0, settings };
  const align = { kind: "align", site, scope, revision: 1, access: 0, version: 1 };
  const hold = { kind: "hold", site, access: 0 };
  const poll = () =>
    ctx.app.inject({ method: "POST", url: "/api/fleet/report/" + site + "/next", headers: bearer(key) });
  beforeAll(async () => {
    ctx = await buildTestApp((a) => registerFleet(a, db));
    const admins = await Promise.all([ctx.tokenFor("ADMINISTRATOR"), ctx.tokenFor("ADMINISTRATOR")]);
    [author, reviewer] = admins.map((a) => a.token);
    authorId = admins[0].user.id;
    for (const { user: u } of admins)
      await db.user.create({
        data: {
          id: u.id,
          username: tag + u.username,
          role: u.role,
          passwordHash: u.passwordHash,
          mfaSecret: "test",
          displayName: tag,
        },
      });
    await db.fleetUnit.create({ data: { id: scope, name: tag, kind: "REGION" } });
    await db.fleetHotel.create({
      data: {
        ...hotel,
        unitId: scope,
        keyHash: createHash("sha256").update(key).digest("hex"),
        healthReport: { security },
        inventory: { configuration: { policy: defaults } },
      },
    });
  });
  afterAll(async () => {
    await db.fleetReview.deleteMany({ where: { target: { in: [scope, site] } } });
    await db.fleetTask.deleteMany({ where: { hotelId: site } });
    await db.fleetHotel.deleteMany({ where: { id: site } });
    await db.fleetDevicePolicy.deleteMany({ where: { scope } });
    await db.fleetUnit.deleteMany({ where: { id: scope } });
    await db.user.deleteMany({ where: { displayName: tag } });
    await db.auditEvent.deleteMany({ where: { target: { contains: tag } } });
    await ctx.app.close();
    await db.$disconnect();
  });
  it("restricts reports and changes to admins and rejects malformed inputs", async () => {
    const viewer = (await ctx.tokenFor("VIEWER")).token;
    expect((await get(viewer)).statusCode).toBe(403);
    expect((await post({ change: baseline, reason: "ticket 987" }, viewer)).statusCode).toBe(403);
    expect((await propose({ ...baseline, settings: { ...settings, maxOverdue: -1 } })).statusCode).toBe(400);
    expect((await get()).json().rows[0]).toMatchObject({ id: site, compliance: "unassigned" });
  });
  it("allows one independent decision without sending devices anything", async () => {
    const { id } = (await propose(baseline)).json();
    expect(id).toBeTruthy();
    expect((await propose(baseline)).statusCode).toBe(409);
    expect((await decide(id, "approve", author)).statusCode).toBe(409);
    expect((await Promise.all([decide(id), decide(id)])).map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const result = (await get()).json();
    expect(result.rows[0]).toMatchObject({ scope, compliance: "drift", correctable: true });
    expect(result.reviews.find((r: { id: string }) => r.id === id)).not.toHaveProperty("requesterStamp");
    expect((await poll()).statusCode).toBe(204);
  });
  it("prevents direct changes to managed defaults and refuses holds on simulators", async () => {
    const response = await ctx.app.inject({
      method: "POST",
      url: "/api/fleet/hotels/" + site + "/actions",
      headers: bearer(author),
      payload: { id: randomUUID(), payload: { kind: "policy", settings: { ...defaults, cast: false } } },
    });
    expect(response.statusCode).toBe(409);
    expect(response.body).toContain("centrally managed");
    await db.fleetHotel.update({ where: { id: site }, data: { healthSimulated: true } });
    expect((await propose(hold)).statusCode).toBe(409);
    await db.fleetHotel.update({ where: { id: site }, data: { healthSimulated: false } });
  });
  it("stops changed authority before approval and records withdrawals and rejections", async () => {
    const { id } = (await propose(hold)).json();
    await db.user.update({ where: { id: authorId }, data: { privilegeRevision: { increment: 1 } } });
    expect((await decide(id)).statusCode).toBe(409);
    expect((await decide(id, "withdraw", author)).json().state).toEqual("withdrawn");
    expect((await decide((await propose(hold)).json().id, "reject")).json().state).toEqual("rejected");
  });
  it("cancels a correction if the approving admin loses access before delivery", async () => {
    const { taskId } = (await decide((await propose(align)).json().id)).json();
    const { actorId } = await db.fleetTask.findUniqueOrThrow({ where: { id: taskId } });
    await db.user.update({ where: { id: actorId }, data: { active: false } });
    try {
      expect((await poll()).statusCode).toBe(204);
      expect((await db.fleetTask.findUniqueOrThrow({ where: { id: taskId } })).state).toBe("cancelled");
    } finally {
      await db.user.update({ where: { id: actorId }, data: { active: true } });
    }
  });
  it("blocks stale settings at pickup, then delivers a newly approved task once", async () => {
    const { taskId } = (await decide((await propose(align)).json().id)).json();
    const inventory = { configuration: { policy: { ...defaults, version: 2 } } };
    await db.fleetHotel.update({ where: { id: site }, data: { inventory } });
    expect((await poll()).statusCode).toBe(204);
    expect((await db.fleetTask.findUniqueOrThrow({ where: { id: taskId } })).state).toBe("cancelled");
    const next = await propose({ ...align, version: 2 });
    const approved = (await decide(next.json().id)).json();
    expect((await poll()).json()).toMatchObject({
      id: approved.taskId,
      payload: { kind: "policy", settings: { ...defaults, cast: false, version: 2 } },
    });
    expect((await poll()).statusCode).toBe(204);
    const res = await ctx.app.inject({
      method: "POST",
      url: "/api/fleet/report/" + site + "/result",
      headers: bearer(key),
      payload: { id: approved.taskId, state: "completed", outcome: "Policy updated" },
    });
    expect(res.statusCode).toBeLessThan(300);
    expect((await get()).json().reviews.find((x: { id: string }) => x.id === next.json().id).task.state).toBe(
      "completed",
    );
  });
  it("keeps a simulated hotel out of the live score while its reporter negotiates after restart", async () => {
    const id = tag + "sim";
    await db.fleetHotel.create({
      data: {
        id,
        name: tag + " lab",
        region: tag,
        healthSimulated: true,
        keyHash: createHash("sha256").update(key).digest("hex"),
      },
    });
    try {
      const res = await ctx.app.inject({
        method: "POST",
        url: "/api/fleet/report/" + id,
        headers: bearer(key),
        payload: { version: 1, captured: new Date().toISOString(), rooms: [], devices: [], controls: [] },
      });
      expect(res.statusCode).toBe(204);
      const data = (await get()).json();
      expect(data.rows.find((h: { id: string }) => h.id === id)).toMatchObject({ simulated: true });
      expect((await propose({ kind: "hold", site: id, access: 0 })).statusCode).toBe(409);
    } finally {
      await db.fleetHotel.delete({ where: { id } });
    }
  });
  it("expires requests and cancels queued work on reviewed containment", async () => {
    const { id } = (await propose(hold)).json();
    await db.fleetReview.update({ where: { id }, data: { expires: new Date(0) } });
    expect((await decide(id)).statusCode).toBe(409);
    const { taskId } = (await decide((await propose({ ...align, version: 2 })).json().id)).json();
    expect((await decide((await propose(hold)).json().id)).statusCode).toBe(200);
    expect((await db.fleetTask.findUniqueOrThrow({ where: { id: taskId } })).state).toBe("cancelled");
    expect((await get()).json().rows[0].held).toBe(true);
    expect(await db.auditEvent.count({ where: { method: "REVIEW", target: { contains: tag } } })).toBeGreaterThan(
      6,
    );
  });
});
