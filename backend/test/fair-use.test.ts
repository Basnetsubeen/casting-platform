import { beforeEach, describe, expect, it } from "vitest";
import { allowanceOf, busyPercent, limitsFor, type BusyWindow } from "../src/fair-use.js";
import type { AllowEntry, PortalClient } from "../src/portal-client.js";
import { WifiReconciler } from "../src/wifi-reconcile.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import { localDay } from "../src/wifi.js";

const MB = 1_000_000;
const MAC = "aa:bb:cc:dd:ee:01", OTHER = "aa:bb:cc:dd:ee:02";
const at = (h: number, m = 0, day = 23) => new Date(2026, 11, day, h, m); // 23 December 2026 is a Wednesday
const evening: BusyWindow = { days: [3], from: "18:00", to: "23:00", percent: 50, planIds: [] };

class Gateway implements PortalClient {
  pushed: AllowEntry[] = [];
  rows: { mac: string; ip: string; down: number; up: number }[] = [];
  async putAllowlist(entries: AllowEntry[]) { this.pushed = entries; }
  async counters() { return this.rows; }
  async lookup() { return null; }
  async health() { return { ok: true, applied: true }; }
}

let store: MemoryWifiStore, gateway: Gateway, now: Date, planId: string;
const pass = () => new WifiReconciler(store, gateway, { error: () => undefined, info: () => undefined }, () => now).runOnce();
const start = (patch = {}) => store.startSession({ mac: MAC, ip: "10.10.20.37", method: "TERMS", planId, codeId: null, downKbps: 20_000, upKbps: 10_000, startedAt: new Date(now.getTime() - 60_000), expiresAt: new Date(now.getTime() + 8 * 3_600_000), ...patch });

beforeEach(async () => {
  store = new MemoryWifiStore();
  gateway = new Gateway();
  now = at(12);
  planId = (await store.createPlan({ name: "Standard", downKbps: 20_000, upKbps: 10_000, maxDevices: 3, durationMinutes: 1440, dataMb: 1000, dataPer: "DAY", slowDownKbps: 2000, slowUpKbps: 1000 })).id;
});

describe("busy hours", () => {
  it("apply between the two times, on the chosen days and plans", () => {
    expect(busyPercent([evening], "p", at(17, 59))).toBe(100);
    expect(busyPercent([evening], "p", at(18))).toBe(50);
    expect(busyPercent([evening], "p", at(23))).toBe(100);
    expect(busyPercent([evening], "p", at(19, 0, 24))).toBe(100);
    expect(busyPercent([{ ...evening, planIds: ["other"] }], "p", at(19))).toBe(100);
  });
  it("carry past midnight into the next day", () => {
    const late = { ...evening, from: "22:00", to: "02:00" };
    expect(busyPercent([late], "p", at(1, 30, 24))).toBe(50);
    expect(busyPercent([late], "p", at(1, 30, 23))).toBe(100);
  });
  it("use the lowest share when two overlap", () => {
    expect(busyPercent([evening, { ...evening, percent: 30 }], "p", at(19))).toBe(30);
  });
});

describe("allowance", () => {
  it("comes from the device, then the code, then the plan", async () => {
    const plan = (await store.getPlan(planId))!;
    expect(allowanceOf(plan, null, null)).toBe(1000);
    expect(allowanceOf(plan, { dataMb: 5000 }, null)).toBe(5000);
    expect(allowanceOf(plan, { dataMb: 5000 }, { dataMb: 200, unlimited: false })).toBe(200);
    expect(allowanceOf(plan, { dataMb: 5000 }, { dataMb: 200, unlimited: true })).toBeNull();
  });
  it("slows a device once today's data is used, and not before", async () => {
    await start();
    await store.addUsage(localDay(now), MAC, "", planId, 900 * MB, 50 * MB);
    await pass();
    expect(gateway.pushed).toEqual([{ mac: MAC, ip: "10.10.20.37", downKbps: 20_000, upKbps: 10_000 }]);
    await store.addUsage(localDay(now), MAC, "", planId, 60 * MB, 0);
    await pass();
    expect(gateway.pushed).toEqual([{ mac: MAC, ip: "10.10.20.37", downKbps: 2000, upKbps: 1000 }]);
    now = at(12, 0, 24);
    await store.updateSession((await store.activeByMac(MAC))!.id, { expiresAt: at(20, 0, 24) });
    await pass();
    expect(gateway.pushed[0].downKbps).toBe(20_000);
  });
  it("is shared by every device on one code", async () => {
    const [code] = await store.createCodes(["SHARE1"], { kind: "GUEST", planId, createdBy: "t" });
    await start({ method: "CODE", codeId: code.id });
    await start({ mac: OTHER, ip: "10.10.20.38", method: "CODE", codeId: code.id });
    await store.addUsage(localDay(now), MAC, code.id, planId, 700 * MB, 0);
    await store.addUsage(localDay(now), OTHER, code.id, planId, 400 * MB, 0);
    await pass();
    expect(gateway.pushed.map((e) => e.downKbps)).toEqual([2000, 2000]);
  });
  it("can last the whole stay, counting sign-ins that already ended", async () => {
    await store.updatePlan(planId, { dataPer: "STAY" });
    const [code] = await store.createCodes(["STAY11"], { kind: "GUEST", planId, createdBy: "t" });
    const first = await start({ method: "CODE", codeId: code.id });
    await store.updateSession(first.id, { bytesDown: 1100 * MB });
    await start({ method: "CODE", codeId: code.id });
    const [limit] = (await limitsFor(store, await store.activeSessions(), now)).values();
    expect(limit).toMatchObject({ usedBytes: 1100 * MB, dataMb: 1000, reason: "data", downKbps: 2000 });
  });
  it("never makes a slow connection faster", async () => {
    await start({ downKbps: 1000, upKbps: 500 });
    await store.addUsage(localDay(now), MAC, "", planId, 2000 * MB, 0);
    await pass();
    expect(gateway.pushed[0]).toMatchObject({ downKbps: 1000, upKbps: 500 });
  });
});

describe("a rule for one device", () => {
  const rule = { label: "Smart TV 1204", downKbps: null, upKbps: null, dataMb: null, blocked: false, unlimited: false, until: null, updatedBy: "it" };
  it("keeps its speed after the guest signs in again", async () => {
    await store.saveDeviceRules([MAC], { ...rule, downKbps: 5000, upKbps: 3000 });
    await start();
    await start();
    await pass();
    expect(gateway.pushed).toEqual([{ mac: MAC, ip: "10.10.20.37", downKbps: 5000, upKbps: 3000 }]);
  });
  it("can lift every limit", async () => {
    await store.saveFairUse({ busy: [evening] });
    await store.saveDeviceRules([MAC], { ...rule, unlimited: true });
    now = at(19);
    await start();
    await store.addUsage(localDay(now), MAC, "", planId, 5000 * MB, 0);
    await pass();
    expect(gateway.pushed[0].downKbps).toBe(20_000);
  });
  it("can block it, and signs it out", async () => {
    await start();
    await store.saveDeviceRules([MAC], { ...rule, blocked: true });
    await pass();
    expect(gateway.pushed).toEqual([]);
    expect(await store.activeByMac(MAC)).toBeNull();
  });
  it("blocks a listed printer too", async () => {
    await store.addAllowedDevice({ name: "Printer", kind: "PRINTER", mac: MAC, ip: "10.10.20.9", downKbps: 1000, upKbps: 1000, createdBy: "t" });
    await store.saveDeviceRules([MAC], { ...rule, blocked: true });
    await pass();
    expect(gateway.pushed).toEqual([]);
  });
  it("stops at its end date and is cleared away", async () => {
    await store.saveDeviceRules([MAC], { ...rule, blocked: true, until: at(11) });
    await start();
    await pass();
    expect(gateway.pushed).toHaveLength(1);
    expect(await store.deviceRules()).toEqual([]);
  });
});

it("busy hours and a used-up allowance don't add up; the lower speed counts", async () => {
  await store.saveFairUse({ busy: [{ ...evening, percent: 5 }] });
  now = at(19);
  await start();
  await store.addUsage(localDay(now), MAC, "", planId, 2000 * MB, 0);
  await pass();
  expect(gateway.pushed[0]).toMatchObject({ downKbps: 1000, upKbps: 500 });
});

it("shows what each device is using now", async () => {
  await start();
  let ms = 0;
  const r = new WifiReconciler(store, gateway, { error: () => undefined, info: () => undefined }, () => new Date(now.getTime() + ms));
  gateway.rows = [{ mac: MAC, ip: "10.10.20.37", down: 1000, up: 500 }];
  expect((await r.live()).size).toBe(0);
  ms = 1000; // too soon for a new reading
  gateway.rows = [{ mac: MAC, ip: "10.10.20.37", down: 9999, up: 9999 }];
  expect((await r.live()).size).toBe(0);
  ms = 5000;
  gateway.rows = [{ mac: MAC, ip: "10.10.20.37", down: 626_000, up: 500 }];
  expect((await r.live()).get(MAC)).toEqual({ downKbps: 1000, upKbps: 0 });
});
