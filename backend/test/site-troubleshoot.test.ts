import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requirePermission } from "../src/auth.js";
import { runSite } from "../src/fleet/delegate.js";
import { mayRun, siteAction } from "../src/fleet/site-actions.js";
import { registerSite } from "../src/fleet/site.js";
import { dmPermission } from "../src/permissions.js";
import { bearer, buildTestApp } from "./helpers.js";

afterEach(() => { delete process.env.FLEET_DELEGATION_ENABLED; });
const device = "3f0c2a53-6a5e-4a0e-9d1c-0d6f5a1b2c3d";

/** A hotel whose device manager answers for one Chromecast in room 401. */
async function hotel(platform = "chromecast", refuses = false) {
  const calls: { method: string; path: string; actor: string }[] = [];
  const built = await buildTestApp((a) => {
    a.route({
      method: ["GET", "POST"], url: "/api/dm/*",
      preHandler: requirePermission((req) => dmPermission(req.method, (req.params as { "*": string })["*"])),
      handler: async (req, reply) => {
        const path = (req.params as { "*": string })["*"];
        calls.push({ method: req.method, path, actor: req.account!.username });
        if (!path.startsWith("devices/" + device)) return reply.notFound();
        if (path.endsWith("/diagnostics")) return { checks: [
          { id: "reachability", ok: true, detail: "10.10.30.11 answers" }, { id: "cast-port", ok: false, detail: "Port 8009 on 10.10.30.11 is closed" }] };
        if (path.endsWith("/actions")) return [{ key: platform === "chromecast" ? "cast:reboot" : "adb:reboot" }];
        if (path.includes("/actions/")) return refuses ? reply.code(422).send({ ok: false }) : { ok: true };
        return { id: device, roomNumber: "401", platform };
      },
    });
  });
  return { ...built, calls };
}

describe("hotel staff checking a device from the hub", () => {
  it("runs the hotel's own checks and returns no addresses", async () => {
    process.env.FLEET_DELEGATION_ENABLED = "1";
    const { app, calls } = await hotel();
    try {
      const r = await runSite(app, { action: "device.check", device, room: "401" }, "desk");
      expect(r).toEqual({ state: "completed", outcome: "1 of 2 checks passed. Failed: Cast service.", data: [{ id: "reachability", ok: true }, { id: "cast-port", ok: false }] });
      expect(calls.every((c) => c.actor === "hub:desk")).toBe(true);
    } finally { await app.close(); }
  });

  it("restarts it through the hotel's own action, and refuses a device that moved or is gone", async () => {
    process.env.FLEET_DELEGATION_ENABLED = "1";
    const { app, calls } = await hotel();
    try {
      expect(await runSite(app, { action: "device.restart", device, room: "401" }, "desk")).toMatchObject({ state: "completed" });
      expect(calls.at(-1)).toMatchObject({ method: "POST", path: `devices/${device}/actions/cast:reboot` });
      expect(await runSite(app, { action: "device.restart", device, room: "402" }, "desk")).toMatchObject({ state: "failed", outcome: "Device assignment changed." });
      expect(await runSite(app, { action: "device.check", device: randomUUID(), room: "401" }, "desk")).toMatchObject({ state: "failed" });
      expect(calls.filter((c) => c.path.includes("/actions/"))).toHaveLength(1);
    } finally { await app.close(); }
  });

  it("says so when the device refuses the restart", async () => {
    process.env.FLEET_DELEGATION_ENABLED = "1";
    const { app } = await hotel("chromecast", true);
    try {
      expect(await runSite(app, { action: "device.restart", device, room: "401" }, "desk")).toEqual({ state: "failed", outcome: "Device refused the restart." });
    } finally { await app.close(); }
  });

  it("needs its own right for each, and a real device id", () => {
    expect(mayRun(["site.devices.view"], "device.check")).toBe(false);
    expect(mayRun(["site.devices.check"], "device.check")).toBe(true);
    expect(mayRun(["site.devices.check"], "device.restart")).toBe(false);
    expect(mayRun(["site.devices.restart"], "device.restart")).toBe(true);
    expect(siteAction.safeParse({ action: "device.restart", device: "../devices", room: null }).success).toBe(false);
  });
});

describe("restart limits on the hub", () => {
  async function hub(earlier: { created: Date; payload: unknown }[]) {
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const findMany = vi.fn().mockResolvedValue(earlier);
    const tx = {
      $queryRaw: vi.fn(),
      fleetHotel: { findUnique: vi.fn().mockResolvedValue({ id: "au-1", keyHash: "k", received: new Date(), inventory: { configuration: {} }, staffRights: ["site.devices.check", "site.devices.restart"] }) },
      fleetTask: { createMany, findMany, updateMany: vi.fn() },
    };
    const db = { $transaction: (run: (v: typeof tx) => Promise<unknown>) => run(tx) } as unknown as PrismaClient;
    const { app, tokenFor, store } = await buildTestApp((a) => registerSite(a, db));
    const me = await tokenFor("SITE_STAFF");
    await store.update(me.user.id, { fleetHotels: ["au-1"], siteRights: ["site.devices.check", "site.devices.restart"] });
    const post = (request: object) => app.inject({ method: "POST", url: "/api/site/hotels/au-1/actions", headers: bearer(me.token), payload: { id: randomUUID(), request } });
    return { app, post, createMany, findMany };
  }
  const restarted = (id: string, minutes: number) => ({ created: new Date(Date.now() - minutes * 60_000), payload: { kind: "site", request: { action: "device.restart", device: id, room: "401" } } });
  const request = { action: "device.restart", device, room: "401" };

  it("waits ten minutes before restarting the same device again", async () => {
    const h = await hub([restarted(device, 4)]);
    try {
      const r = await h.post(request);
      expect(r.statusCode).toBe(409);
      expect(r.json().message).toBe("This device was restarted 4 minutes ago. Wait 6 more minutes, then check it again.");
      expect(h.createMany).not.toHaveBeenCalled();
      expect((await h.post({ ...request, action: "device.check" })).statusCode).toBe(202);
    } finally { await h.app.close(); }
  });

  it("allows twenty restarts an hour at one hotel", async () => {
    const h = await hub(Array.from({ length: 20 }, () => restarted(randomUUID(), 30)));
    try {
      expect((await h.post(request)).json().message).toBe("This hotel has reached 20 restarts in an hour. Call central operations if many devices are down.");
    } finally { await h.app.close(); }
    const ok = await hub([restarted(device, 12), ...Array.from({ length: 18 }, () => restarted(randomUUID(), 30))]);
    try {
      expect((await ok.post(request)).statusCode).toBe(202);
      expect(ok.findMany.mock.calls[0][0].where).toMatchObject({ hotelId: "au-1", kind: "site", state: { notIn: ["cancelled", "failed"] } });
    } finally { await ok.app.close(); }
  });
});
