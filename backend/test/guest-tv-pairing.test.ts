import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { registerTvPairing } from "../src/guest-services/pairing.js";
import { roomTvFor } from "../src/guest-services/token.js";
import { bearer, buildTestApp } from "./helpers.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function setup() {
  const room = { id: "r1", roomNumber: "201", isActive: true };
  const roomTv = { create: vi.fn().mockResolvedValue({ id: "tv1" }), deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    updateMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() };
  const db = { room: { findUnique: vi.fn().mockResolvedValue(room) }, roomTv };
  const server = await buildTestApp(app => registerTvPairing(app, db as unknown as PrismaClient));
  return { ...server, db, roomTv };
}

it("issues a 6-digit code, stores only its hash and requires tablets.manage", async () => {
  const { app, tokenFor, roomTv, db } = await setup();
  const url = "/api/ops/rooms/201/tvs";
  const desk = bearer((await tokenFor("FRONT_DESK")).token);
  const admin = bearer((await tokenFor("ADMINISTRATOR")).token);
  expect((await app.inject({ method: "POST", url, headers: desk, payload: { label: "Bedroom" } })).statusCode).toBe(403);
  expect((await app.inject({ method: "DELETE", url: "/api/ops/room-tvs/tv1", headers: desk })).statusCode).toBe(403);
  expect((await app.inject({ method: "POST", url, headers: admin, payload: { label: "" } })).statusCode).toBe(400);
  const res = await app.inject({ method: "POST", url, headers: admin, payload: { label: "Bedroom" } });
  const { id, code, codeUntil } = res.json();
  expect(code).toMatch(/^[0-9]{6}$/);
  expect(id).toBe("tv1");
  expect(codeUntil).toBeTruthy();
  expect(roomTv.deleteMany).toHaveBeenCalledWith({ where: { roomId: "r1", tokenHash: null, codeUntil: { lt: expect.any(Date) } } });
  expect(roomTv.create.mock.calls[0][0].data).toMatchObject({ roomId: "r1", label: "Bedroom", codeHash: sha(code) });
  db.room.findUnique.mockResolvedValueOnce(null);
  const missing = await app.inject({ method: "POST", url, headers: admin, payload: { label: "Bedroom" } });
  expect(missing.statusCode).toBe(404);
  expect(missing.json().message).toBe("Room unavailable.");
  expect((await app.inject({ method: "DELETE", url: "/api/ops/room-tvs/tv1", headers: admin })).statusCode).toBe(204);
  expect(roomTv.deleteMany).toHaveBeenLastCalledWith({ where: { id: "tv1" } });
  await app.close();
});

it("pairs once: a 64-hex token replaces the code, a second use fails, 13 misses are limited, guest Wi-Fi is blocked", async () => {
  const { app, roomTv } = await setup();
  roomTv.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 });
  roomTv.findUnique.mockResolvedValue({ label: "Bedroom", room: { roomNumber: "201" } });
  const pair = (code: string, remoteAddress?: string) =>
    app.inject({ method: "POST", url: "/api/tv/pair", payload: { code }, remoteAddress });
  const ok = await pair("123456");
  const { token, room, label } = ok.json();
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect([room, label]).toEqual(["201", "Bedroom"]);
  expect(ok.headers["cache-control"]).toBe("no-store");
  expect(roomTv.updateMany.mock.calls[0][0]).toMatchObject({
    where: { codeHash: sha("123456"), codeUntil: { gt: expect.any(Date) }, tokenHash: null, room: { isActive: true } },
    data: { codeHash: null, codeUntil: null, tokenHash: sha(token), pairedAt: expect.any(Date), lastSeen: expect.any(Date) },
  });
  const again = await pair("123456");
  expect(again.statusCode).toBe(400);
  expect(again.json().message).toBe("The setup code is invalid, used or expired.");
  expect((await pair("12345x")).statusCode).toBe(400);
  for (let i = 0; i < 10; i++) await pair("000000");
  expect((await pair("000000")).statusCode).toBe(429);
  expect((await pair("000000", "10.10.20.8")).statusCode).toBe(403);
  await app.close();
});

it("roomTvFor rejects missing, unknown and deleted TVs, keeps inactive-room TVs and refreshes lastSeen at most once a minute", async () => {
  const find = vi.fn();
  const update = vi.fn().mockResolvedValue({ count: 1 });
  const db = { roomTv: { findUnique: find, updateMany: update } } as unknown as PrismaClient;
  const req = (h?: string) => ({ headers: h ? { "x-room-tv": h } : {} }) as never;
  const secret = "a".repeat(64);
  expect(await roomTvFor(db, req())).toBeNull();
  expect(await roomTvFor(db, req("nothex"))).toBeNull();
  expect(find).not.toHaveBeenCalled();
  find.mockResolvedValueOnce(null);
  expect(await roomTvFor(db, req(secret))).toBeNull();
  expect(find).toHaveBeenCalledWith({ where: { tokenHash: sha(secret) }, include: { room: true } });
  // An inactive room keeps its TV paired; the routes answer it as vacant.
  find.mockResolvedValueOnce({ id: "tv1", lastSeen: new Date(), room: { isActive: false } });
  expect((await roomTvFor(db, req(secret)))?.tv.id).toBe("tv1");
  find.mockResolvedValueOnce({ id: "tv1", lastSeen: new Date(), room: { isActive: true } });
  expect((await roomTvFor(db, req(secret)))?.tv.id).toBe("tv1");
  expect(update).not.toHaveBeenCalled();
  find.mockResolvedValueOnce({ id: "tv1", lastSeen: new Date(Date.now() - 120_000), room: { isActive: true } });
  await roomTvFor(db, req(secret));
  expect(update).toHaveBeenCalledWith({ where: { id: "tv1" }, data: { lastSeen: expect.any(Date) } });
  // A TV removed between the lookup and the refresh still yields its normal result, not a P2025.
  update.mockResolvedValueOnce({ count: 0 });
  find.mockResolvedValueOnce({ id: "tv1", lastSeen: null, room: { isActive: true } });
  expect((await roomTvFor(db, req(secret)))?.tv.id).toBe("tv1");
});

it("limits failed setup codes across the whole server to 30 a minute", async () => {
  const { app, roomTv } = await setup();
  roomTv.updateMany.mockResolvedValue({ count: 0 });
  const pair = (remoteAddress: string) => app.inject({ method: "POST", url: "/api/tv/pair", payload: { code: "000000" }, remoteAddress });
  for (let i = 0; i < 30; i++) expect((await pair(`10.0.${Math.floor(i / 10)}.${i}`)).statusCode).toBe(400);
  const res = await pair("10.0.9.9");
  expect([res.statusCode, res.json().message]).toEqual([429, "Try again in a minute."]);
  await app.close();
});
