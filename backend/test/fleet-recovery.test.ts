import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { classifyRecovery, readRecovery, recovery } from "../src/fleet/recovery.js";
import { registerFleet } from "../src/fleet/routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const now = Date.now();
const time = (seconds = 0) => new Date(now + 1000 * seconds).toISOString();
const verified = recovery.parse({
  configured: true, observedAt: time(), lastSuccessAt: time(-600), overdueAt: time(3600),
  runningSince: null, archive: "available", failed: false, restore: "succeeded", testedAt: time(-300),
});

it("credits only a present archive with a recent, matching backup record and removes private data", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fleet-recovery-"));
  const path = join(dir, "status.json");
  const history = join(dir, "history.json");
  const actor = { id: "secret", username: "private" };
  const row = {
    id: "local", startedAt: time(-650), finishedAt: time(-600), outcome: "succeeded", source: "manual",
    archiveAvailable: true, actor, verification: { id: "internal", actor, status: "succeeded",
      requestedAt: time(-500), finishedAt: time(-300), message: "private/path" },
  };
  try {
    await writeFile(path, JSON.stringify({ version: 1, observedAt: time(), configured: true, runningSince: null,
      lastSuccessAt: time(-600), overdueAt: time(3600), lastAttempt: row, alerts: [] }));
    await writeFile(history, JSON.stringify([row]));
    expect(await readRecovery(path, now)).toEqual(verified);
    expect((await readRecovery(path, now + 901000)).observedAt).toBeNull();
    await writeFile(history, JSON.stringify([{ ...row, finishedAt: time(-100), verification: undefined }, row]));
    expect(await readRecovery(path, now)).toMatchObject({ archive: "unknown", restore: "untested" });
    await writeFile(history, "broken");
    expect((await readRecovery(path, now)).archive).toBe("unknown");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("never hides an alert behind a previous restore or credits stale evidence", () => {
  const status = (patch: Partial<typeof verified>) => classifyRecovery({ ...verified, ...patch }, now).recoveryStatus;
  expect(status({})).toBe("verified");
  for (const patch of [{ failed: true }, { overdueAt: time() }, { archive: "missing" }, { restore: "failed" }] as const)
    expect(status(patch)).toBe("incident");
  for (const patch of [{ observedAt: time(-901) }, { testedAt: time(90) }, { configured: false },
    { archive: "unknown" }, { overdueAt: null }, { overdueAt: "invalid" }] as const) expect(status(patch)).toBe("unknown");
  for (const patch of [{ testedAt: time(-601) }, { testedAt: null }, { restore: "queued" }, { restore: "running" }] as const)
    expect(status(patch)).toBe("untested");
});

// Explicit loopback fixture only. Never inherit an appliance DATABASE_URL.
const url = process.env.FLEET_RECOVERY_TEST_URL;
it.skipIf(!url)("negotiates telemetry and scopes current coverage by brand, health and reporting age", async () => {
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_recovery_test");
  const db = new PrismaClient({ datasourceUrl: url });
  const { app, tokenFor } = await buildTestApp(a => registerFleet(a, db));
  const hotels = "/api/fleet/hotels";
  const brand = randomUUID();
  const ids: string[] = [];
  try {
    const admin = bearer((await tokenFor("ADMINISTRATOR")).token);
    const viewer = bearer((await tokenFor("VIEWER")).token);
    const cases = [verified, { ...verified, failed: true }, { ...verified, restore: "running" }, undefined,
      { ...verified, configured: false }, verified, verified];
    for (const [n, sample] of cases.entries()) {
      const id = brand + "-" + n;
      const result = await app.inject({ method: "POST", url: hotels, headers: admin,
        payload: { id, name: id, region: "Test", brand: n === 6 ? "Other" : brand } });
      expect(result.statusCode).toBe(201);
      ids.push(id);
      const post = (data: unknown) => app.inject({ method: "POST", url: "/api/fleet/report/" + id,
        headers: bearer(result.json().key), payload: { version: 1, captured: time(), rooms: [],
          devices: [], controls: [], recovery: data } });
      expect((await post({ ...verified, actor: "no" })).statusCode).toBe(400);
      const response = await post(sample);
      expect(response.statusCode).toBe(204);
      expect(response.headers["x-fleet-recovery"]).toBe("1");
      expect(response.headers["x-fleet-alerts"]).toBe("1");
      expect((await post(sample)).statusCode).toBe(409);
    }
    await db.fleetHotel.update({ where: { id: ids[5] }, data: { received: new Date(now - 900000) } });
    const counts = { verified: 1, incident: 1, untested: 1, unknownRecovery: 2 };
    for (const [filter, count] of Object.entries(counts)) {
      const list = await app.inject({ url: hotels + "?brand=" + brand + "&filter=" + filter, headers: viewer });
      expect(list.json().summary).toMatchObject({ ...counts, online: 5, offline: 1 });
      expect(list.json().total).toBe(count);
      expect(list.json().rows[0]).not.toHaveProperty("inventory");
    }
    const detail = hotels + "/" + ids[1];
    expect((await app.inject({ url: detail })).statusCode).toBe(401);
    expect((await app.inject({ url: detail, headers: viewer })).json().inventory.recovery.failed).toBe(true);
  } finally {
    await db.fleetHotel.deleteMany({ where: { id: { in: ids } } });
    await app.close();
    await db.$disconnect();
  }
});
