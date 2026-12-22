import { beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { MemoryWifiStore, PrismaWifiStore } from "../src/wifi-store.js";

let store: MemoryWifiStore;
const t0 = new Date("2026-12-03T12:00:00Z");
const later = new Date("2026-12-04T12:00:00Z");

const planData = { name: "Standard", downKbps: 10000, upKbps: 5000, maxDevices: 3, durationMinutes: 1440 };

beforeEach(() => {
  store = new MemoryWifiStore();
});

describe("MemoryWifiStore", () => {
  it("returns the one free plan", async () => {
    await store.createPlan(planData);
    const free = await store.createPlan({ ...planData, name: "Free", isFreePlan: true });
    expect((await store.freePlan())?.id).toBe(free.id);
  });

  it("makes plans unique on code text and finds codes case-insensitively stored upper-case", async () => {
    const plan = await store.createPlan(planData);
    const [c] = await store.createCodes(["ABCD2345"], { kind: "GUEST", planId: plan.id, createdBy: "fd" });
    expect((await store.findCode("ABCD2345"))?.id).toBe(c.id);
    await expect(store.createCodes(["ABCD2345"], { kind: "GUEST", planId: plan.id, createdBy: "fd" })).rejects.toThrow();
  });

  it("replaces a device's active session when it signs in again", async () => {
    const plan = await store.createPlan(planData);
    const base = { ip: "10.10.20.37", method: "TERMS" as const, planId: plan.id, codeId: null, downKbps: 1000, upKbps: 500, startedAt: t0, expiresAt: later };
    const first = await store.startSession({ ...base, mac: "aa:bb:cc:dd:ee:01" });
    const second = await store.startSession({ ...base, mac: "aa:bb:cc:dd:ee:01", ip: "10.10.20.40" });
    const old = (await store.listSessions({})).find((s) => s.id === first.id)!;
    expect(old.endReason).toBe("REPLACED");
    expect(old.endedAt).not.toBeNull();
    expect((await store.activeSessions()).map((s) => s.id)).toEqual([second.id]);
    expect((await store.activeByMac("aa:bb:cc:dd:ee:01"))?.ip).toBe("10.10.20.40");
  });

  it("lists active sessions on a code", async () => {
    const plan = await store.createPlan(planData);
    const [c] = await store.createCodes(["ABCD2345"], { kind: "GUEST", planId: plan.id, createdBy: "fd" });
    const base = { ip: "10.10.20.37", method: "CODE" as const, planId: plan.id, downKbps: 1000, upKbps: 500, startedAt: t0, expiresAt: later };
    const s = await store.startSession({ ...base, mac: "aa:bb:cc:dd:ee:01", codeId: c.id });
    await store.startSession({ ...base, mac: "aa:bb:cc:dd:ee:02", ip: "10.10.20.38", codeId: null });
    expect((await store.activeByCode(c.id)).map((x) => x.id)).toEqual([s.id]);
    await store.endSession(s.id, "DISCONNECTED", later);
    expect(await store.activeByCode(c.id)).toEqual([]);
  });

  it("adds usage onto the same day, device and code", async () => {
    await store.addUsage("2026-12-03", "aa:bb:cc:dd:ee:01", "", "p1", 100, 10);
    await store.addUsage("2026-12-03", "aa:bb:cc:dd:ee:01", "", "p1", 50, 5);
    expect(await store.usage("2026-12-01", "2026-12-31")).toEqual([
      { day: "2026-12-03", mac: "aa:bb:cc:dd:ee:01", codeId: "", planId: "p1", bytesDown: 150, bytesUp: 15 },
    ]);
  });

  it("purges usage before a day", async () => {
    await store.addUsage("2026-09-03", "m", "", "p1", 1, 1);
    await store.addUsage("2026-09-04", "m", "", "p1", 1, 1);
    await store.purgeUsageBefore("2026-09-04");
    expect((await store.usage("2026-01-01", "2026-12-31")).map((u) => u.day)).toEqual(["2026-09-04"]);
  });

  it("stores and returns assets", async () => {
    const { id } = await store.putAsset("image/png", Buffer.from([1, 2, 3]));
    expect(await store.getAsset(id)).toEqual({ id, mime: "image/png", data: Buffer.from([1, 2, 3]) });
    expect(await store.getAsset("missing")).toBeNull();
  });
});

const url = process.env.WAN_SESSION_TEST_URL;
it.skipIf(!url)("preserves counters when CPU contention delays the replacement insert", async () => {
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/wan_delay_test");
  const db = new PrismaClient({ datasourceUrl: url });
  const sessions = new PrismaWifiStore(db);
  const mac = "02:05:05:22:33:11";
  const data = { mac, ip: "192.0.2.22", method: "TERMS" as const, planId: "wan-delay", codeId: null,
    downKbps: 2000, upKbps: 500, startedAt: t0, expiresAt: later };
  try {
    const old = await sessions.startSession(data);
    await sessions.updateSession(old.id, { lastDownCounter: 391, lastUpCounter: 200 });
    db.$use(async (params, next) => {
      const result = await next(params);
      if (params.model === "WifiSession" && params.action === "updateMany")
        await new Promise(resolve => setTimeout(resolve, 6100));
      return result;
    });
    const current = await sessions.startSession({ ...data, startedAt: new Date(+t0 + 1000) });
    expect(current).toMatchObject({ lastDownCounter: 391, lastUpCounter: 200 });
    expect((await sessions.getSession(old.id))?.endReason).toBe("REPLACED");
    expect(await db.wifiSession.count({ where: { mac, endedAt: null } })).toBe(1);
  } finally {
    await db.wifiSession.deleteMany({ where: { mac, planId: data.planId } });
    await db.$disconnect();
  }
}, 25_000);
