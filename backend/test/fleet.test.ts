import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { inventory, report, type Report } from "../src/fleet/report.js";
import { health, registerFleet } from "../src/fleet/routes.js";
import { openAlerts, projectDevices, reporterConfig } from "../src/fleet/reporter.js";
import { bearer, buildTestApp } from "./helpers.js";

const captured = new Date().toISOString(),
  old = new Date(Date.now() - 600000).toISOString();
const room = { number: "101", active: true, tablet: old, requests: 2 };
const device = {
  id: "81acfbbb-3b7b-47a3-8c26-444444444444",
  kind: "tv",
  room: "101",
  platform: "generic",
  status: "online",
  checked: captured,
  seen: captured,
} as const;
const sample: Report = { version: 1, captured, rooms: [room], devices: [device], controls: [] };

describe("central monitoring", () => {
  it("is opt-in, validates reporting credentials and restricts plaintext to loopback", () => {
    expect(reporterConfig({})).toBeNull();
    const env = {
      FLEET_URL: "https://central.invalid",
      FLEET_REPORT_KEY: "f".repeat(64),
      FLEET_HOTEL_ID: "syd-01",
    };
    expect(reporterConfig(env)?.endpoint).toBe("https://central.invalid/api/fleet/report/syd-01");
    for (const FLEET_URL of [
      "http://central.invalid",
      "https://a:b@central.invalid",
      "https://central.invalid/key",
    ]) {
      expect(() => reporterConfig({ ...env, FLEET_URL })).toThrow();
    }
  });
  it("excludes network identifiers, credentials, guests and playback metadata", () => {
    const source = {
      ...device,
      roomNumber: "101",
      ip: "192.0.2.1",
      serial: "s",
      name: "guest",
      state: { status: "online", lastChecked: captured, lastSeen: captured, nowPlaying: { title: "private" } },
    };
    expect(projectDevices([source])).toEqual([device]);
    for (const rooms of [[room, room], [{ ...room, guest: "private" }], [{ ...room, pairingCode: "1234" }]]) {
      expect(report.safeParse({ ...sample, rooms }).success).toBe(false);
    }
    expect(report.safeParse({ ...sample, devices: [device, device] }).success).toBe(false);
    expect(report.safeParse({ ...sample, devices: [source] }).success).toBe(false);
  });
  it("shares brand, model and firmware only with a hub that asks, never serial, MAC or address", () => {
    const source = { ...device, roomNumber: "101", ip: "192.0.2.1", mac: "AA:BB:CC:00:00:01", serial: "s", brand: "LG", model: " 55US" + "x".repeat(200), firmware: "1\u0000",
      state: { status: "online", lastChecked: captured, lastSeen: captured } };
    expect(projectDevices([source])).toEqual([device]);
    const [out] = projectDevices([source], true);
    expect(out).toMatchObject({ ...device, brand: "LG", firmware: "1" });
    expect(Object.keys(out).sort()).toEqual([...Object.keys(device), "brand", "firmware", "model"].sort());
    expect(report.safeParse({ ...sample, devices: [out], setup: { expected: 2, waiting: 1 } }).success).toBe(true);
    expect(inventory({ ...sample, setup: { expected: 2, waiting: 1 } }).inventory).toMatchObject({ setup: { expected: 2, waiting: 1 } });
  });
  it("keeps missing inventories unknown and counts stale observations separately", () => {
    const state = inventory(
      {
        ...sample,
        devices: null,
        controls: [{ kind: "light", room: "101", label: "Ceiling", status: "online", checked: old }],
      },
      [device],
    );
    expect(state).toMatchObject({
      managerDown: true,
      issues: true,
      unknown: 2,
      overdue: 1,
      requests: 2,
      faults: 0,
    });
    expect(state.inventory.devices[0].status).toBe("unknown");
    expect(inventory({ ...sample, devices: [{ ...device, status: "offline" }] }).faults).toBe(1);
  });
  it("carries open alerts without detail or staff names and flags a hotel with a critical one", async () => {
    const row = { kind: "iptv", severity: "critical", title: "Channel 7 has no healthy feed", openedAt: new Date(old), ackAt: null };
    const db = { alert: { findMany: async () => [row] } } as unknown as PrismaClient;
    const alerts = await openAlerts(db);
    expect(alerts).toEqual([{ kind: "iptv", severity: "critical", title: row.title, since: old, acknowledged: false }]);
    const healthy = { ...sample, rooms: [{ ...room, tablet: captured }], recovery: undefined };
    const parse = (a?: unknown) => report.safeParse({ ...healthy, alerts: a });
    const before = inventory(healthy);
    expect(parse(alerts).success).toBe(true);
    expect(parse(undefined).success).toBe(true);
    expect(parse(Array(201).fill(alerts[0])).success).toBe(false);
    expect(parse([{ ...alerts[0], ackBy: "someone" }]).success).toBe(false);
    expect(before.inventory).not.toHaveProperty("alerts");
    expect(before.issues).toBe(false);
    expect(inventory({ ...healthy, alerts })).toMatchObject({ issues: true, inventory: { alerts } });
    expect(inventory({ ...healthy, alerts: [{ ...alerts[0], severity: "warning" }] }).issues).toBe(false);
  });
  it("does not show previous readings as live after the hotel misses its heartbeat", () => {
    const current = { revoked: false, received: new Date(), issues: false };
    expect(health(current, Date.now())).toBe("healthy");
    expect(health({ ...current, issues: true }, Date.now())).toBe("attention");
    expect(health(current, Date.now() + 181000)).toBe("offline");
    expect(health({ ...current, revoked: true }, Date.now())).toBe("revoked");
    expect(health({ ...current, received: null }, Date.now())).toBe("waiting");
  });
  it("separates reporting, read-only fleet accounts and administrator permissions", async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const db = { fleetHotel: { findFirst } } as unknown as PrismaClient;
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
    const viewer = bearer((await tokenFor("VIEWER")).token);
    const desk = bearer((await tokenFor("FRONT_DESK")).token);
    const url = "/api/fleet/hotels";
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect((await app.inject({ url, headers: desk })).statusCode).toBe(403);
    expect((await app.inject({ url, method: "POST", headers: viewer, payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ url: url + "?page=0", headers: viewer })).statusCode).toBe(400);
    for (const headers of [viewer, bearer("0".repeat(64))]) {
      expect(
        (await app.inject({ url: "/api/fleet/report/au-1", method: "POST", headers, payload: sample })).statusCode,
      ).toBe(401);
    }
    expect(findFirst).toHaveBeenCalledTimes(1);
    await app.close();
  });
});
