import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { it, expect, describe, vi } from "vitest";
import { operation } from "../src/fleet/commands.js";
import { execute, runDevice } from "../src/fleet/execute.js";
import { registerFleet } from "../src/fleet/routes.js";
import { buildTestApp, bearer } from "./helpers.js";

const id = randomUUID(),
  actor = "technician";
const device = { id, roomNumber: "101", platform: "android-tv" };
const restart = { kind: "restart", device: id, room: "101", confirmed: true } as const;
const channel = {
  kind: "RADIO",
  number: 15,
  name: "FM",
  source: "udp://@239.1.2.3:1234",
  backupSource: null,
  guideId: null,
  isActive: true,
};

describe("remote controls", () => {
  it("denies viewers both action delivery and private history", async () => {
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, {} as PrismaClient));
    const headers = bearer((await tokenFor("VIEWER")).token);
    const url = "/api/fleet/hotels/hotel-1/actions";
    expect((await app.inject({ url, headers })).statusCode).toBe(403);
    expect(
      (await app.inject({ url, method: "POST", headers, payload: { id: randomUUID(), payload: restart } }))
        .statusCode,
    ).toBe(403);
    await app.close();
  });
  it("requires explicit confirmation and allows only supported payloads", () => {
    for (const data of [
      { ...restart, confirmed: false },
      { ...restart, args: {} },
      { ...restart, device: "101" },
      { kind: "remove", id, version: 1 },
    ])
      expect(operation.safeParse(data).success).toBe(false);
    expect(operation.parse({ kind: "create", channel })).toMatchObject({
      channel: { source: "udp://239.1.2.3:1234" },
    });
    for (const invalid of [
      { source: "http://example.invalid/" },
      { backupSource: "udp://239.1.2.3:1234" },
      { number: 0 },
    ])
      expect(operation.safeParse({ kind: "create", channel: { ...channel, ...invalid } }).success).toBe(false);
  });
  it("returns only known diagnostic categories", async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(device)
      .mockResolvedValueOnce({
        checks: [
          { id: "adb-auth", ok: false, detail: "private" },
          { id: "private", ok: false },
          { id: "cast-port", ok: null },
          { id: "reachability", ok: true },
        ],
      });
    const result = await runDevice({ kind: "diagnose", device: id, room: "101" }, actor, call);
    expect(result.outcome).toBe("1 of 3 checks passed. Failed: TV authorization, device check.");
  });
  it("rechecks room, platform and advertised adapter actions", async () => {
    for (const d of [
      { ...device, roomNumber: "202" },
      { ...device, id: randomUUID() },
      { ...device, platform: "lg-webos" },
      device,
    ]) {
      const call = vi.fn().mockResolvedValueOnce(d).mockResolvedValueOnce([]);
      expect((await runDevice(restart, actor, call)).state).toBe("failed");
      expect(call.mock.calls.every(([, post]) => !post)).toBe(true);
    }
  });
  it.each([
    ["android-tv", "adb"],
    ["chromecast", "cast"],
  ])("handles ambiguous %s restart once", async (platform, key) => {
    const call = vi
      .fn()
      .mockResolvedValueOnce({ ...device, platform })
      .mockResolvedValueOnce([{ key: key + ":reboot" }])
      .mockRejectedValueOnce(Error("timeout"));
    expect((await runDevice(restart, actor, call)).state).toBe("unconfirmed");
    expect(call).toHaveBeenLastCalledWith("/devices/" + id + "/actions/" + key + ":reboot", true, actor);
    expect(call).toHaveBeenCalledTimes(3);
  });
  it("rejects expired, misdirected and duplicate deliveries before calling hardware", async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 0 });
    const db = { fleetTask: { createMany } } as unknown as PrismaClient;
    const call = vi.fn();
    const task = {
      actor,
      hotelId: "au-1",
      id: randomUUID(),
      expires: new Date(Date.now() + 60000).toISOString(),
      payload: restart,
    };
    for (const delivery of [{ ...task, expires: new Date(0).toISOString() }, { ...task, hotelId: "au-2" }, task])
      await expect(execute(db, "au-1", delivery, call)).rejects.toThrow();
    expect(createMany).toHaveBeenCalledOnce();
    expect(call).not.toHaveBeenCalled();
  });

  it("cancels queued work if the administrator loses access before pickup", async () => {
    const updateMany = vi.fn();
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: "au-1" }]),
      user: { findUnique: vi.fn().mockResolvedValue({ active: true, role: "VIEWER" }) },
      fleetTask: { updateMany },
    };
    const db = {
      fleetHotel: { findFirst: vi.fn().mockResolvedValue({ id: "au-1" }) },
      fleetTask: {
        findUnique: vi.fn().mockResolvedValue({ id, state: "queued", actorId: actor, payload: restart }),
      },
      $transaction: (run: (v: typeof tx) => Promise<unknown>) => run(tx),
    } as unknown as PrismaClient;
    const { app } = await buildTestApp((a) => registerFleet(a, db));
    try {
      const reply = await app.inject({
        url: "/api/fleet/report/au-1/next",
        method: "POST",
        headers: bearer("a".repeat(64)),
        payload: {},
      });
      expect(reply.statusCode).toBe(204);
      expect(updateMany).toHaveBeenCalledWith({
        where: { id, state: "queued" },
        data: expect.objectContaining({ slot: null, state: "cancelled" }),
      });
    } finally {
      await app.close();
    }
  });

  it("records a failed channel edit without replacing a newer hotel version", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    const update = vi.fn();
    const db = {
      fleetTask: { createMany: vi.fn().mockResolvedValue({ count: 1 }), update },
      iptvChannel: { updateMany },
    } as unknown as PrismaClient;
    const result = await execute(
      db,
      "au-1",
      {
        id,
        actor,
        hotelId: "au-1",
        expires: new Date(Date.now() + 60000).toISOString(),
        payload: { kind: "edit", version: 7, id: "station", channel },
      },
      vi.fn(),
    );
    expect(result.state).toBe("failed");
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "station", version: 7 } }));
    expect(update).toHaveBeenCalledWith({ where: { id }, data: expect.objectContaining({ state: "failed" }) });
  });
});
