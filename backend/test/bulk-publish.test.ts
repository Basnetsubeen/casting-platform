import { gunzipSync } from "node:zlib";
import { expireMany } from "../src/fleet/tasks.js";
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
        "art",
        "art/wf-test",
        "submit/abc",
        "continue/abc",
        "rollback/abc",
        "history",
        "history/abc",
        "history/abc/results",
      ]) {
        const url = "/api/fleet/hotels/bulk/" + path;
        const options = path.startsWith("history") || path.startsWith("art/") ? { url } : { url, method: "POST" as const, payload: {} };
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
    const create = vi.fn((actor: string) => [{ actor }]);
    const db = {
      $queryRaw: async (sql: TemplateStringsArray, _id: string, _title: string, actor: string) =>
        sql[0].includes("INSERT") ? create(actor) : hotels,
      fleetBatch: { deleteMany: vi.fn() },
    };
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
  it("bounds query sizes, preserves reviewed rooms and rejects over-capacity targets", async () => {
    const publishing = Array.from({ length: 200 }, (_, i) => ({ ...base, number: String(100 + i) }));
    const targets = Array.from({ length: 250 }, (_, i) => ({ id: "hotel-" + i, rooms: null }));
    const extra = { ...base, number: "301" };
    let over = false;
    const reads: number[] = [];
    const saved = vi.fn();
    const db = {
      $queryRaw: async (sql: TemplateStringsArray, ...args: unknown[]) => {
        if (sql[0].includes("INSERT")) {
          saved(args[0]);
          return [{ id: args[0], title: args[1] }];
        }
        const {values} = args[0] as {values:string[]};
        reads.push(values.length);
        return values.map((id) => ({
          id,
          name: id,
          received: new Date(),
          config: {
            publishing: over && id === "hotel-0" ? [...publishing, extra] : publishing,
            channels: [tv, radio],
          },
        }));
      },
      fleetBatch: { deleteMany: vi.fn() },
    };
    const { app, tokenFor } = await buildTestApp((a) => registerFleet(a, db as unknown as PrismaClient));
    try {
      const headers = bearer((await tokenFor("ADMINISTRATOR")).token);
      const run = (sites: typeof targets, encoding: string) =>
        app.inject({
          url: "/api/fleet/hotels/bulk/preview",
          method: "POST",
          headers: { ...headers, "accept-encoding": encoding },
          payload: { title: "Capacity", changes: patch, targets: sites },
        });
      expect((await run([...targets, { id: "extra", rooms: null }], "gzip")).statusCode).toBe(400);
      expect(reads).toHaveLength(0);
      const response = await run(targets, "br, gzip");
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-encoding"]).toBe("gzip");
      const plan = JSON.parse(gunzipSync(response.rawPayload).toString()).plan;
      expect(plan.hotels.length).toBe(250);
      expect(plan.hotels[249].rooms.length).toBe(200);
      expect(reads).toHaveLength(10);
      expect(Math.max(...reads)).toBe(25);
      over = true;
      expect((await run(targets, "identity")).statusCode).toBe(409);
      expect(saved).toHaveBeenCalledTimes(1);
      const identity = await run(targets.slice(1, 5), "gzip;q=0");
      expect(identity.headers["content-encoding"]).toBeUndefined();
      expect(identity.json().plan.hotels.length).toBe(4);
    } finally {
      await app.close();
    }
  });
  it("expires a whole batch in two updates and distinguishes claimed tasks", async () => {
    const updateMany = vi.fn();
    const db = { fleetTask: { updateMany } } as unknown as PrismaClient;
    const ids = Array.from({ length: 250 }, (_, i) => "hotel-" + i);
    await expireMany(db, []);
    expect(updateMany).not.toHaveBeenCalled();
    await expireMany(db, ids);
    expect(updateMany).toHaveBeenCalledTimes(2);
    for (const [index, [state, closed]] of [
      ["queued", "expired"],
      ["claimed", "unconfirmed"],
    ].entries()) {
      expect(updateMany.mock.calls[index][0]).toMatchObject({
        where: { slot: { in: ids }, state, expires: { lte: expect.any(Date) } },
        data: { slot: null, state: closed },
      });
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
      siteConfig: { findUnique: async () => null },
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
