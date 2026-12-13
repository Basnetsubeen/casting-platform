import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { it, expect, describe, vi } from "vitest";
import { operation, delivery } from "../src/fleet/commands.js";
import {
  applyRelease,
  changes,
  mark,
  nextMark,
  sameRoom,
  resolveLineup,
  channelScope,
  mediaPolicy,
  type Release,
} from "../src/fleet/editions.js";
import { registerFleet } from "../src/fleet/routes.js";
import { buildTestApp, bearer } from "./helpers.js";

const room = { id: randomUUID(), roomNumber: "101", publication: null };
const base = mark(room);
const tv = {
  number: 1,
  id: "local",
  name: "Hotel TV",
  version: 2,
  kind: "TV" as const,
  isActive: true,
  source: "udp://239.1.2.3:5000",
};
const radio = { ...tv, number: 3, id: "radio", name: "Music", kind: "RADIO" as const };
const patch = { lineup: [3, 1], tablet: { tv: true, radio: false, cast: false } };
const publish: Release = {
  kind: "publish",
  batchId: randomUUID(),
  changes: patch,
  rooms: [base],
  channels: resolveLineup(patch.lineup, [tv, radio]),
  restore: null,
};

describe("bulk publishing", () => {
  it("requires an administrator for previews, history, delivery and restoration", async () => {
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, {} as PrismaClient));
    try {
      const headers = bearer((await tokenFor("VIEWER")).token);
      for (const path of [
        "preview",
        "submit/abc",
        "rollback/abc",
        "history",
        "history/abc",
        "history/abc/results",
      ]) {
        const url = "/api/fleet/hotels/bulk/" + path;
        const options = path.startsWith("history") ? { url } : { url, method: "POST" as const, payload: {} };
        expect((await app.inject(options)).statusCode).toBe(401);
        expect((await app.inject({ ...options, headers })).statusCode).toBe(403);
      }
    } finally {
      await app.close();
    }
  });
  it("freezes exact rooms and local channel IDs in an administrator's preview without dispatching", async () => {
    const extra = mark({ ...room, id: randomUUID(), roomNumber: "102" });
    const hotels = ["west", "east"].map((id) => ({
      id,
      name: id,
      received: new Date(),
      config: { publishing: [base, extra], channels: [{ ...tv, id }, radio] },
    }));
    const create = vi.fn(async ({ data }) => data);
    const db = { $queryRaw: async () => hotels, fleetBatch: { create, deleteMany: vi.fn() } };
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db as unknown as PrismaClient));
    try {
      const { token, user } = await tokenFor("ADMINISTRATOR");
      const preview = (targets: unknown) =>
        app.inject({
          method: "POST",
          url: "/api/fleet/hotels/bulk/preview",
          headers: bearer(token),
          payload: { targets, changes: patch, title: "Guest welcome" },
        });
      const west = { id: "west", rooms: null },
        east = { id: "east", rooms: ["102"] };
      const r = await preview([west, east]);
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({
        actor: user.username,
        plan: {
          hotels: [
            { id: "west", rooms: [base, extra], channels: [{ id: "west" }, { id: "radio" }] },
            { id: "east", rooms: [extra], channels: [{ id: "east" }, { id: "radio" }] },
          ],
        },
      });
      expect(r.body).not.toContain(tv.source);
      for (const invalid of [[west, west], [{ ...east, rooms: ["103"] }], [{ ...east, rooms: ["101", "101"] }]]) {
        expect((await preview(invalid)).statusCode).toBe(409);
      }
      hotels[1].config.channels[0].isActive = false;
      expect((await preview([west, east])).statusCode).toBe(409);
      expect(create).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
  it("prevents bypassing preview via single-hotel actions", () => {
    expect(operation.safeParse(publish).success).toBe(false);
    const job = {
      id: randomUUID(),
      hotelId: "west",
      actor: "admin",
      expires: new Date().toISOString(),
      payload: publish,
    };
    expect(delivery.safeParse(job).success).toBe(true);
    for (const bad of [
      { rooms: [] },
      { rooms: [base, base] },
      { changes: {} },
      { changes: { lineup: [1, 1] } },
      { kind: "rollback" },
    ]) {
      expect(delivery.safeParse({ ...job, payload: { ...publish, ...bad } }).success).toBe(false);
    }
    expect(changes.safeParse({ tablet: { ...patch.tablet, version: 0 } }).success).toBe(false);
  });
  it("keeps untouched assignments and clears only explicit resets", () => {
    const id = randomUUID(),
      before = nextMark(base, patch, id);
    const after = nextMark(before, { tablet: null }, randomUUID());
    expect(after).toMatchObject({ revision: 2, lineupId: id, tabletId: null });
    expect(sameRoom(base, mark({ ...room, id: randomUUID() }))).toBe(false);
    expect(sameRoom(base, { ...base, revision: 1 })).toBe(false);
  });
  it("uses the local catalog without copying stream addresses", () => {
    expect(publish.channels.map((c) => c.id)).toEqual(["local", "radio"]);
    expect(publish.channels[0]).not.toHaveProperty("source");
    expect(() => resolveLineup([1], [{ ...tv, isActive: false }])).toThrow("missing");
  });
  it("aborts an entire property before writing on room or channel drift", async () => {
    const write = vi.fn();
    const tx = {
      room: { findMany: async () => [room] },
      iptvChannel: { findMany: async () => [radio, { ...tv, version: 3 }] },
      roomEdition: { create: write },
      $executeRaw: write,
    };
    const db = { $transaction: (fn: Function) => fn(tx) } as unknown as PrismaClient;
    await expect(
      applyRelease(db, "west", randomUUID(), { ...publish, rooms: [base, { ...base, number: "102" }] }),
    ).rejects.toThrow("Room changed");
    await expect(applyRelease(db, "west", randomUUID(), publish)).rejects.toThrow("Channel changed");
    expect(write).not.toHaveBeenCalled();
  });
  it("rejects a rollback after another publication even if current marks were supplied", async () => {
    const restore = randomUUID(),
      current = nextMark(nextMark(base, patch, restore), { tablet: null }, randomUUID());
    const write = vi.fn();
    const tx = {
      room: { findMany: async () => [{ ...room, publication: current }] },
      fleetTask: { findFirstOrThrow: async () => ({ prior: [base] }) },
      $executeRaw: write,
    };
    const db = { $transaction: (fn: Function) => fn(tx) } as unknown as PrismaClient;
    await expect(
      applyRelease(db, "west", randomUUID(), { ...publish, kind: "rollback", restore, rooms: [current] }),
    ).rejects.toThrow("Newer publication");
    expect(write).not.toHaveBeenCalled();
  });
  it("filters TV and radio by room and applies a room iPad policy ahead of defaults", async () => {
    const pub = { lineup: { channelIds: ["local"] }, tablet: { tablet: patch.tablet } };
    const db = {
      room: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({ isActive: true, publication: pub })
          .mockResolvedValueOnce(null),
      },
    } as unknown as PrismaClient;
    expect(await channelScope(db, {})).toEqual({});
    expect(await channelScope(db, { room: "101" })).toEqual({ id: { in: ["local"] } });
    expect(await channelScope(db, { room: "missing" })).toEqual({ id: { in: [] } });
    expect(mediaPolicy(pub, { tv: true, radio: true, cast: true })).toEqual(patch.tablet);
  });
});
