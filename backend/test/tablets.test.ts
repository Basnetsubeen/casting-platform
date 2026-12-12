import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { afterEach, expect, it, vi } from "vitest";
import { registerTablets } from "../src/tablets.js";
import { bearer, buildTestApp } from "./helpers.js";

afterEach(() => { vi.unstubAllEnvs(); });

async function setup() {
  vi.stubEnv("ROOM_CONTROL_URL", "");
  const room = { id: "r1", roomNumber: "201", isActive: true, guestDisplayName: "Previous guest",
    guestDeparture: new Date(0), reservationId: "private" };
  const roomTablet = {
    findUniqueOrThrow: vi.fn(),
    findUnique: vi.fn().mockResolvedValue({ room, lastSeen: new Date(), privacy: true, stay: randomUUID() }),
    upsert: vi.fn(), updateMany: vi.fn(), update: vi.fn(),
  };
  const tx = { roomTablet, room: { findUniqueOrThrow: vi.fn().mockResolvedValue(room) }, $queryRaw: vi.fn() };
  const db = { room: { findUnique: vi.fn().mockResolvedValue(room) }, roomTablet,
    hotelLandingPage: { findFirst: vi.fn().mockResolvedValue({ hotelName: "The Haven" }) },
    $transaction: (fn: (client: typeof tx) => Promise<unknown>) => fn(tx) };
  const server = await buildTestApp(app => registerTablets(app, db as unknown as PrismaClient));
  return { ...server, tx, roomTablet };
}

it("limits routine settings to the authenticated stay and preserves other presets on edit and reset", async () => {
  const { app, tx, roomTablet } = await setup();
  const stay = randomUUID();
  const save = (slot: string, settings: object | null) => app.inject({
    method: "POST", url: "/api/tablet/actions", headers: { cookie: "hotelTablet=" + "b".repeat(64) },
    payload: { stay, command: { type: "routine", slot, settings } },
  });
  const movie = { temperature: 20.5, tv: true, curtain: "close", scene: "Cinema", privacy: false };
  expect((await save("movie", { ...movie, room: "202" })).statusCode).toBe(400);
  expect((await save("movie", { temperature: 29 })).statusCode).toBe(400);
  expect((await save("movie", {})).statusCode).toBe(400);
  expect((await save("other", movie)).statusCode).toBe(400);
  expect(tx.$queryRaw).not.toHaveBeenCalled();
  tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValue([{ roomId: "r1" }]);
  tx.room.findUniqueOrThrow.mockResolvedValue({ isActive: true, guestDisplayName: "Guest" });
  expect((await save("movie", movie)).statusCode).toBe(403);
  expect(roomTablet.update).not.toHaveBeenCalled();
  const morning = { scene: "Bright" };
  roomTablet.findUniqueOrThrow.mockResolvedValueOnce({ routines: { morning } })
    .mockResolvedValueOnce({ routines: { morning, movie } });
  expect((await save("movie", movie)).statusCode).toBe(200);
  expect(roomTablet.update).toHaveBeenCalledWith({ where: { roomId: "r1" }, data: { routines: { morning, movie } } });
  expect((await save("movie", null)).statusCode).toBe(200);
  expect(roomTablet.update).toHaveBeenLastCalledWith({ where: { roomId: "r1" }, data: { routines: { morning } } });
  await app.close();
});

it("keeps device provisioning admin-only and exchanges a single-use code for a private cookie", async () => {
  const { app, tokenFor, roomTablet } = await setup();
  const desk = bearer((await tokenFor("FRONT_DESK")).token);
  const admin = bearer((await tokenFor("ADMINISTRATOR")).token);
  const url = "/api/ops/tablets/201/code";
  expect((await app.inject({ method: "POST", url, headers: desk })).statusCode).toBe(403);
  expect((await app.inject({ method: "DELETE", url: "/api/ops/tablets/201", headers: desk })).statusCode).toBe(403);
  expect(roomTablet.upsert).not.toHaveBeenCalled();
  const { code } = (await app.inject({ method: "POST", url, headers: admin })).json();
  const digest = createHash("sha256").update(code).digest("hex");
  expect(roomTablet.upsert.mock.calls[0][0].update.codeHash).toBe(digest);
  roomTablet.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
  const enroll = () => app.inject({ method: "POST", url: "/api/tablet/enroll", payload: { code } });
  const result = await enroll();
  expect(result.headers["set-cookie"]).toMatch(/hotelTablet=[0-9a-f]{64}; HttpOnly; Secure; SameSite=Strict/);
  expect(roomTablet.updateMany.mock.calls[0][0]).toMatchObject({
    where: { codeHash: digest, codeUntil: { gt: expect.any(Date) } }, data: { codeHash: null, codeUntil: null },
  });
  expect((await enroll()).statusCode).toBe(400);
  await app.close();
});

it("blocks guest Wi-Fi, withholds expired guest details and rejects stale actions", async () => {
  const { app, tx, roomTablet } = await setup();
  const headers = { cookie: "hotelTablet=" + "a".repeat(64) };
  const url = "/api/tablet";
  expect((await app.inject({ url, headers, remoteAddress: "10.10.20.8" })).statusCode).toBe(403);
  expect(roomTablet.findUnique).not.toHaveBeenCalled();
  const result = await app.inject({ url, headers });
  expect(result.headers["cache-control"]).toBe("no-store");
  expect(result.json()).toEqual({ hotel: "The Haven", room: "201", stay: null });
  const payload = { stay: randomUUID(), command: { type: "privacy", value: true } };
  tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ roomId: "r1" }]);
  const send = () => app.inject({ method: "POST", url: url + "/actions", headers, payload });
  expect((await send()).statusCode).toBe(403);
  expect((await send()).statusCode).toBe(403);
  expect(roomTablet.update).not.toHaveBeenCalled();
  await app.close();
});
