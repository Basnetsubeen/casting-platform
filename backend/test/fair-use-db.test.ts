import { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { limitsFor } from "../src/fair-use.js";
import { localDay } from "../src/wifi.js";
import { PrismaWifiStore } from "../src/wifi-store.js";

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL;

it.skipIf(!url)("keeps data allowances, device limits and busy hours in PostgreSQL, for a full gateway", async () => {
  expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
  const db = new PrismaClient({ datasourceUrl: url }), store = new PrismaWifiStore(db), tag = Date.now().toString(36).toUpperCase(), before = await store.fairUse();
  const macs = Array.from({ length: 4000 }, (_, i) => "02:77:00:00:" + [i >> 8, i & 255].map((v) => v.toString(16).padStart(2, "0")).join(":"));
  const plans: string[] = [];
  try {
    const day = await store.createPlan({ name: "Day " + tag, downKbps: 10_000, upKbps: 5000, maxDevices: 3, durationMinutes: 1440, dataMb: 1000, slowDownKbps: 2000, slowUpKbps: 500 });
    const stay = await store.createPlan({ name: "Stay " + tag, downKbps: 20_000, upKbps: 20_000, maxDevices: 3, durationMinutes: 1440, dataMb: 1000, dataPer: "STAY" });
    plans.push(day.id, stay.id);
    const [code] = await store.createCodes(["F" + tag], { kind: "GUEST", planId: stay.id, createdBy: "t", dataMb: 3000 });
    expect(code.dataMb).toBe(3000);

    const now = new Date(), expiresAt = new Date(now.getTime() + 3_600_000);
    const row = (mac: string, i: number, planId = day.id, codeId: string | null = null, bytes = 0) => ({ mac, ip: `10.77.${i >> 8}.${i & 255}`, method: codeId ? "CODE" : "TERMS", planId, codeId, downKbps: 10_000, upKbps: 5000, startedAt: now, expiresAt, bytesDown: BigInt(bytes) });
    await db.wifiSession.createMany({ data: macs.slice(2).map((mac, i) => row(mac, i + 2)) });
    // Two devices share the code's 3 GB, and have used 3.1 GB between them.
    await db.wifiSession.createMany({ data: [row(macs[0], 0, stay.id, code.id, 1.6e9), row(macs[1], 1, stay.id, code.id, 1.5e9)] });
    await store.addUsage(localDay(now), macs[2], "", day.id, 1.2e9, 0);
    await store.addUsage(localDay(now), macs[3], "", day.id, 1.2e9, 0);
    await store.saveDeviceRules([macs[3]], { label: "Bar till", unlimited: true, updatedBy: "t" } as never);
    await store.saveDeviceRules(macs.slice(4, 504), { downKbps: 1500, updatedBy: "t" } as never);

    const sessions = (await store.listSessions({ active: true, limit: 4096 })).filter((s) => plans.includes(s.planId)), at = performance.now();
    const limits = await limitsFor(store, sessions, now), took = performance.now() - at;
    const of = (mac: string) => limits.get(sessions.find((s) => s.mac === mac)!.id);
    expect(sessions).toHaveLength(4000);
    expect(of(macs[0])).toMatchObject({ reason: "data", usedBytes: 3.1e9, dataMb: 3000 });
    expect(of(macs[2])).toMatchObject({ reason: "data", downKbps: 2000, upKbps: 500 });
    expect(of(macs[3])).toMatchObject({ reason: null, dataMb: null });
    expect(of(macs[4])).toMatchObject({ reason: null, downKbps: 1500, upKbps: 5000 });
    expect(took).toBeLessThan(1500); // runs every few seconds on the appliance

    await store.saveDeviceRules([macs[4]], { until: new Date(now.getTime() - 1000), updatedBy: "t" });
    await store.endDeviceRules(now);
    expect((await store.deviceRules()).some((r) => r.mac === macs[4])).toBe(false);
    const busy = [{ days: [1], from: "19:00", to: "23:00", percent: 50, planIds: [day.id] }];
    await store.saveFairUse({ busy });
    expect((await store.fairUse()).busy).toEqual(busy);
    // Head office's hours are kept apart and don't replace the hotel's.
    await store.saveStandardHours([{ ...busy[0], percent: 20 }]);
    expect(await store.fairUse()).toEqual({ busy, standard: [{ ...busy[0], percent: 20 }] });
    await store.saveStandardHours([]);
    console.log(`limits for 4000 devices: ${Math.round(took)} ms`);
  } finally {
    await store.saveFairUse(before);
    await store.removeDeviceRules(macs);
    await db.wifiSession.deleteMany({ where: { planId: { in: plans } } });
    await db.wifiUsageDaily.deleteMany({ where: { planId: { in: plans } } });
    await db.wifiCode.deleteMany({ where: { planId: { in: plans } } });
    await db.wifiPlan.deleteMany({ where: { id: { in: plans } } });
    await db.$disconnect();
  }
}, 30_000);
