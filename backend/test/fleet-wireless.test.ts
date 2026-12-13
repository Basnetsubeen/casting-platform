import { describe, it, expect, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { artworkReader } from "../src/fleet/tasks.js";
import { registerFleet } from "../src/fleet/routes.js";
import { buildTestApp, bearer } from "./helpers.js";
import { changes } from "../src/fleet/editions.js";
import {
  applyWireless,
  decodeImage,
  PlanInUse,
  projectWireless,
  snapshot,
  wireless,
} from "../src/fleet/wireless.js";
import { DEFAULT_PORTAL_SETTINGS } from "../src/wifi.js";

const initial = snapshot.parse({
  portal: { ...DEFAULT_PORTAL_SETTINGS, hotelName: "Hotel Quay", networkName: "Quay Guest" },
  plans: [],
  revision: 0,
});
const plan = {
  name: "Day pass",
  use: "free",
  maxDevices: 3,
  durationMinutes: 1440,
  downKbps: 25000,
  upKbps: 5000,
};
const release = wireless.parse({ design: { headline: "Hello" }, plans: [plan] });

describe("hotel Wi-Fi releases", () => {
  it("previews 250 complete hotels in bounded queries and rejects individual rooms", async () => {
    const targets = Array.from({ length: 250 }, (_, i) => ({ id: "hotel-" + i, rooms: null }));
    const reads: number[] = [];
    const db = {
      $queryRaw: async (sql: TemplateStringsArray, ...args: unknown[]) => {
        if (sql[0].includes("INSERT")) return [{ id: args[0], title: args[1] }];
        const { values } = args[0] as { values: string[] };
        reads.push(values.length);
        return values.map((id) => ({ id, name: id, received: new Date(), config: { wifi: initial } }));
      },
      fleetBatch: { deleteMany: vi.fn() },
    };
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db as unknown as PrismaClient));
    try {
      const headers = bearer((await tokenFor("ADMINISTRATOR")).token);
      const preview = (sites: unknown) =>
        app.inject({
          url: "/api/fleet/hotels/bulk/preview",
          method: "POST",
          headers,
          payload: { title: "Wi-Fi", changes: { wifi: release }, targets: sites },
        });
      const response = await preview(targets);
      expect(response.statusCode).toBe(200);
      const hotels = response.json().plan.hotels;
      expect(hotels).toHaveLength(250);
      expect(hotels[249].wifi.after.portal.headline).toBe("Hello");
      expect(reads).toEqual(Array(10).fill(25));
      expect((await preview([{ id: "hotel-0", rooms: ["201"] }])).statusCode).toBe(409);
    } finally {
      await app.close();
    }
  });
  it("preserves local identity and matches names without changing plan IDs", () => {
    const first = projectWireless("east", initial, release);
    const next = projectWireless(
      "east",
      first,
      wireless.parse({
        design: {},
        plans: [{ ...plan, name: " DAY PASS ", downKbps: 50000 }],
      }),
    );
    expect(next.portal).toEqual({ ...initial.portal, headline: "Hello" });
    expect(first.plans[0].downKbps).toBe(25000);
    expect(next.plans).toEqual([{ ...first.plans[0], name: "DAY PASS", downKbps: 50000 }]);
    expect(next.revision).toBe(2);
  });
  it("resolves a separate room plan for each property and keeps the free plan", () => {
    const patch = wireless.parse({
      design: { methodRoom: true },
      plans: [plan, { ...plan, name: "Suite", use: "room" }],
    });
    const east = projectWireless("east", initial, patch);
    const west = projectWireless("west", initial, patch);
    expect(east.portal.roomPlanId).not.toEqual(west.portal.roomPlanId);
    expect(east.plans.find((p) => p.id === east.portal.roomPlanId)?.name).toBe("Suite");
    expect(east.plans.filter((p) => p.isFreePlan).map((p) => p.name)).toEqual(["Day pass"]);
  });
  it("rejects ambiguous plans, room overrides, missing sign-in and hotel-specific fields", () => {
    for (const plans of [
      [plan, { ...plan, name: "VIP" }],
      [plan, { ...plan, name: "day pass", use: "code" }],
    ]) {
      expect(wireless.safeParse({ design: {}, plans }).success).toBe(false);
    }
    for (const design of [
      { networkName: "ABC" },
      { hotelName: "A" },
      { logoAssetId: "local" },
      { roomPlanId: "A" },
    ]) {
      expect(wireless.safeParse({ design, plans: [] }).success).toBe(false);
    }
    expect(changes.safeParse({ wifi: release, lineup: [1] }).success).toBe(false);
    expect(() => projectWireless("east", initial, { design: { methodRoom: true }, plans: [] })).toThrow(
      /room plan/,
    );
    expect(() => projectWireless("east", initial, { design: { methodCode: false }, plans: [] })).toThrow(
      /sign-in/,
    );
  });
  it("rejects artwork with a mismatched signature", () => {
    expect(() =>
      decodeImage({ mime: "image/png", dataBase64: Buffer.from("not an image").toString("base64") }),
    ).toThrow();
  });
  it("shares only immutable artwork reads, evicts old entries and retries failures", async () => {
    const lookup = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporary"))
      .mockResolvedValue({ mime: "image/png", data: Buffer.from("asset") });
    const load = artworkReader({ portalAsset: { findUniqueOrThrow: lookup } } as unknown as PrismaClient);
    await expect(load("asset")).rejects.toThrow("temporary");
    const results = await Promise.all(Array.from({ length: 250 }, () => load("asset")));
    expect(results[0].dataBase64).toBe(Buffer.from("asset").toString("base64"));
    expect(lookup).toHaveBeenCalledTimes(2);
    for (const key of ["a", "b", "c", "d", "asset"]) await load(key);
    expect(lookup).toHaveBeenCalledTimes(7);
  });
  it("refuses a missing or corrupt cached image before applying any changes", async () => {
    const key = "wf-" + "a".repeat(64);
    const change = wireless.parse({ design: { backgroundAssetId: key }, plans: [] });
    const update = vi.fn();
    const tx = {
      siteConfig: { findMany: async () => [], upsert: update },
      wifiPlan: { findMany: async () => [] },
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: key, digest: "bad" }]),
    };
    const db = { $transaction: (fn: (tx: unknown) => unknown) => fn(tx) } as unknown as PrismaClient;
    const before = { ...initial, portal: DEFAULT_PORTAL_SETTINGS };
    for (let i = 0; i < 2; i++) {
      await expect(
        applyWireless(db, "east", "test", {
          restore: null,
          change,
          art: [],
          wifi: { before, after: projectWireless("east", before, change) },
        }),
      ).rejects.toThrow(/artwork/);
    }
    expect(update).not.toHaveBeenCalled();
  });
  it("writes one full plan release in one statement and aborts on a partial write", async () => {
    const before = { ...initial, portal: DEFAULT_PORTAL_SETTINGS };
    const change = wireless.parse({
      design: {},
      plans: Array.from({ length: 24 }, (_, i) => ({ ...plan, name: "Plan " + i, use: "code" })),
    });
    const after = projectWireless("east", before, change);
    const tx = {
      siteConfig: { findMany: async () => [], upsert: vi.fn() },
      wifiPlan: { findMany: async () => [] },
      $executeRaw: vi.fn().mockResolvedValueOnce(23).mockResolvedValueOnce(24),
      fleetTask: { update: vi.fn() },
    };
    const db = { $transaction: (fn: (tx: unknown) => unknown) => fn(tx) } as unknown as PrismaClient;
    const run = () =>
      applyWireless(db, "east", "test", { restore: null, change, art: [], wifi: { before, after } });
    await expect(run()).rejects.toThrow(/Incomplete/);
    expect(tx.fleetTask.update).not.toHaveBeenCalled();
    expect(tx.siteConfig.upsert).not.toHaveBeenCalled();
    await expect(run()).resolves.toMatchObject({ state: "completed" });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect(JSON.parse(tx.$executeRaw.mock.calls[1][1])).toEqual(after.plans);
  });
  it.each(["code", "session", "local edit"])(
    "leaves an in-use or changed plan intact on rollback (%s)",
    async (reason) => {
      const after = projectWireless("east", initial, release);
      const tx = {
        siteConfig: {
          findMany: async () => [
            { id: "portal", payload: after.portal },
            { id: "fleet-wifi-revision", payload: after.revision },
          ],
        },
        wifiPlan: {
          findMany: async () =>
            reason === "local edit" ? [{ ...after.plans[0], maxDevices: 5 }] : after.plans,
        },
        fleetTask: { findFirstOrThrow: async () => ({ prior: { before: initial, after } }) },
        $executeRaw: vi.fn((sql: TemplateStringsArray) => {
          expect(sql.join(" ")).toContain(reason === "session" ? '"WifiSession"' : '"WifiCode"');
          return 0;
        }),
      };
      const db = { $transaction: (fn: (tx: unknown) => unknown) => fn(tx) } as unknown as PrismaClient;
      const rollback = applyWireless(db, "east", "revert", {
        restore: "publish",
        change: release,
        art: [],
        wifi: { before: after, after: { ...initial, revision: 2 } },
      });
      await expect(rollback).rejects.toThrow(reason === "local edit" ? /Wi-Fi changed/ : PlanInUse);
      expect(tx.$executeRaw).toHaveBeenCalledTimes(reason === "local edit" ? 0 : 1);
    },
  );
});
