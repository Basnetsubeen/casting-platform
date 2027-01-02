import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerTablets } from "../src/tablets.js";
import { bearer, buildTestApp } from "./helpers.js";

afterEach(() => { vi.unstubAllEnvs(); });

async function setup(calls?: Parameters<typeof registerTablets>[3]) {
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
  const server = await buildTestApp(app => {
    app.decorate("localInfo", { snapshot: async () => ({}) } as never);
    registerTablets(app, db as unknown as PrismaClient, undefined, calls);
  });
  return { ...server, db, tx, roomTablet };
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

it("accepts only active request options, saved with source ipad, and sets the alarm through setWake", async () => {
  const { app, tx } = await setup();
  const t = tx as typeof tx & Record<string, unknown>;
  const requestOption = { findFirst: vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ id: "o1" }) };
  const roomRequest = { createMany: vi.fn(), count: vi.fn().mockResolvedValue(0) };
  const wakeUpCall = { findUnique: vi.fn().mockResolvedValue({ roomId: "r1", at: new Date(Date.now() - 60_000),
    snoozedUntil: null, answeredAt: null }), update: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn() };
  Object.assign(t, { requestOption, roomRequest, wakeUpCall });
  tx.$queryRaw.mockResolvedValue([{ roomId: "r1" }]);
  tx.room.findUniqueOrThrow.mockResolvedValue({ isActive: true, guestDisplayName: "Guest" });
  const send = (command: object) => app.inject({ method: "POST", url: "/api/tablet/actions",
    headers: { cookie: "hotelTablet=" + "d".repeat(64) }, payload: { stay: randomUUID(), command } });
  const gone = await send({ type: "request", title: "Champagne" });
  expect([gone.statusCode, gone.json().message]).toEqual([400, "Request unavailable."]);
  expect(requestOption.findFirst).toHaveBeenCalledWith({ where: { title: "Champagne", isActive: true } });
  expect((await send({ type: "request", title: "Water" })).statusCode).toBe(200);
  expect(roomRequest.createMany).toHaveBeenCalledWith({ data: [{ roomId: "r1", title: "Water", source: "ipad" }], skipDuplicates: true });
  expect((await send({ type: "alarm", at: null })).statusCode).toBe(200);
  expect(wakeUpCall.deleteMany).not.toHaveBeenCalled();
  expect(wakeUpCall.update).toHaveBeenCalledWith({ where: { roomId: "r1" }, data: { answeredAt: expect.any(Date) } });
  const at = new Date(Date.now() + 3600_000).toISOString();
  expect((await send({ type: "alarm", at })).statusCode).toBe(200);
  expect(wakeUpCall.upsert.mock.calls[0][0].create).toEqual({ roomId: "r1", at: new Date(at), setBy: "ipad" });
  expect((await send({ type: "alarm", at: new Date(Date.now() - 1000).toISOString() })).statusCode).toBe(400);
  await app.close();
});

it("caps the iPad at 10 open requests across all sources", async () => {
  const { app, tx } = await setup();
  const roomRequest = { createMany: vi.fn(), count: vi.fn().mockResolvedValueOnce(10).mockResolvedValue(9) };
  Object.assign(tx, { requestOption: { findFirst: vi.fn().mockResolvedValue({ id: "o1" }) }, roomRequest });
  tx.$queryRaw.mockResolvedValue([{ roomId: "r1" }]);
  tx.room.findUniqueOrThrow.mockResolvedValue({ isActive: true, guestDisplayName: "Guest" });
  const send = () => app.inject({ method: "POST", url: "/api/tablet/actions",
    headers: { cookie: "hotelTablet=" + "e".repeat(64) }, payload: { stay: randomUUID(), command: { type: "request", title: "Water" } } });
  const full = await send();
  expect([full.statusCode, full.json().message]).toEqual([409, "Too many open requests."]);
  expect(roomRequest.count).toHaveBeenCalledWith({ where: { roomId: "r1", doneAt: null } });
  expect(roomRequest.createMany).not.toHaveBeenCalled();
  expect((await send()).statusCode).toBe(200);
  expect(roomRequest.createMany).toHaveBeenCalledTimes(1);
  await app.close();
});

it("reports wakeAt as the next ring: null once answered, the snooze time while snoozed, else the set time", async () => {
  const { app, db, roomTablet } = await setup(async (r) => ({ number: r.roomNumber }));
  const stay = randomUUID();
  const room = { id: "r1", roomNumber: "201", isActive: true, guestDisplayName: "Guest", reservationId: null, guestDeparture: null,
    pairingCodeUntil: new Date(0) };
  const at = new Date("2026-12-14T07:00:00Z");
  const snoozedUntil = new Date("2026-12-14T07:10:00Z");
  let call: object | null = null;
  roomTablet.findUnique.mockImplementation(async (args: { include: { room: unknown } }) => args.include.room === true
    ? { room, lastSeen: new Date(), stay }
    : { room: { ...room, tvs: [], publication: null, wakeUpCall: call }, privacy: false, stay, routines: {} });
  const none = vi.fn().mockResolvedValue([]);
  Object.assign(db, { siteConfig: { findUnique: vi.fn().mockResolvedValue(null) }, hotelMenu: { findMany: none },
    hotelService: { findMany: none }, announcement: { findMany: none }, guestGroup: { findMany: none }, iptvChannel: { findMany: none },
    roomOrder: { findMany: none }, bookable: { findMany: none }, booking: { findMany: none }, roomRequest: { findMany: none }, requestOption: { findMany: vi.fn().mockResolvedValue([{ title: "Water" }]) } });
  const read = async () => (await app.inject({ url: "/api/tablet", headers: { cookie: "hotelTablet=" + "f".repeat(64) } })).json();
  call = { at, snoozedUntil: null, answeredAt: null };
  const plain = await read();
  expect(plain.phone).toEqual({ number: "201" });
  expect([plain.wakeAt, plain.requestOptions]).toEqual([at.toISOString(), ["Water"]]);
  call = { at, snoozedUntil, answeredAt: null };
  expect((await read()).wakeAt).toBe(snoozedUntil.toISOString());
  call = { at, snoozedUntil, answeredAt: new Date("2026-12-14T07:11:00Z") };
  expect((await read()).wakeAt).toBeNull();
  // The hotel's own language until the booking says otherwise, and one the iPad doesn't speak is no language.
  expect((await read()).language).toBeUndefined();
  await app.close();
  const later = await setup();
  let guestLanguage: string | null = null, occupied = true;
  later.roomTablet.findUnique.mockImplementation(async (args: { include: { room: unknown } }) => ({ room: { ...room, stayId: null, tvClassId: "suite", guestLanguage, guestDisplayName: occupied ? "Guest" : null, tvs: [], publication: null, wakeUpCall: null }, privacy: false, lastSeen: new Date(), stay, routines: {}, ...(args && {}) }));
  Object.assign(later.db, db, { roomTablet: later.roomTablet, tvClass: { findMany: vi.fn().mockResolvedValue([{ id: "std", isDefault: true, published: { language: "it" } }, { id: "suite", isDefault: false, published: { language: "fr" } }]) } });
  const says = async () => (await later.app.inject({ url: "/api/tablet", headers: { cookie: "hotelTablet=" + "e".repeat(64) } })).json().language;
  expect(await says()).toBe("fr");
  guestLanguage = "de-AT"; expect(await says()).toBe("de");
  guestLanguage = "sv"; expect(await says()).toBe("fr");
  guestLanguage = "de"; occupied = false; expect(await says()).toBe("fr");
  await later.app.close();
});

describe("iPads expected by serial number", () => {
  const key = "k".repeat(32);
  const claim = (app: Awaited<ReturnType<typeof setup>>["app"], body: object = {}, remoteAddress = "10.10.30.9") => app.inject({
    method: "POST", url: "/api/tablet/setup", remoteAddress,
    payload: { key, serial: "dmpx 1234", model: "iPad14,3", system: "iPadOS 18.2", ...body },
  });
  async function withKey() {
    const s = await setup();
    const siteConfig = { findUnique: vi.fn().mockResolvedValue({ payload: { hash: createHash("sha256").update(key).digest("hex") } }), upsert: vi.fn() };
    Object.assign(s.db, { siteConfig });
    return { ...s, siteConfig };
  }

  it("gives an expected iPad its room once and keeps its details", async () => {
    const { app, roomTablet } = await withKey();
    roomTablet.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 });
    const res = await claim(app);
    expect(res.statusCode).toBe(204);
    expect(res.headers["set-cookie"]).toMatch(/hotelTablet=[0-9a-f]{64}; HttpOnly; Secure; SameSite=Strict/);
    expect(roomTablet.updateMany.mock.calls[0][0]).toMatchObject({
      where: { serial: "DMPX1234", setupUntil: { gt: expect.any(Date) }, room: { isActive: true } },
      data: { setupUntil: null, codeHash: null, tokenHash: expect.stringMatching(/^[0-9a-f]{64}$/), model: "iPad14,3", system: "iPadOS 18.2" },
    });
    const again = await claim(app);
    expect(again.statusCode).toBe(404);
    expect(again.headers["set-cookie"]).toBeUndefined();
    await app.close();
  });

  it("refuses guest Wi-Fi, a wrong key and guessing", async () => {
    const { app, roomTablet, siteConfig } = await withKey();
    expect((await claim(app, {}, "10.10.20.8")).statusCode).toBe(403);
    for (let i = 0; i < 12; i++) expect((await claim(app, { key: "x".repeat(32) })).statusCode).toBe(403);
    expect((await claim(app)).statusCode).toBe(429);
    siteConfig.findUnique.mockResolvedValue(null);
    expect((await claim(app, {}, "10.10.30.10")).statusCode).toBe(403);
    expect(roomTablet.updateMany).not.toHaveBeenCalled();
    await app.close();
  });

  it("lets only tablet managers add serials and make the key, which is shown once and stored as a hash", async () => {
    const { app, tokenFor, db, roomTablet, siteConfig } = await withKey();
    const desk = bearer((await tokenFor("FRONT_DESK")).token), admin = bearer((await tokenFor("ADMINISTRATOR")).token);
    for (const url of ["/api/ops/tablets/expected", "/api/ops/tablets/setup-key"])
      expect((await app.inject({ method: "POST", url, headers: desk, payload: {} })).statusCode).toBe(403);
    const made = await app.inject({ method: "POST", url: "/api/ops/tablets/setup-key", headers: admin });
    expect(made.json().key).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(JSON.stringify(siteConfig.upsert.mock.calls)).not.toContain(made.json().key);
    Object.assign(roomTablet, { findFirst: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ room: { roomNumber: "305" } }) });
    db.room.findUnique.mockImplementation(async ({ where }: { where: { roomNumber: string } }) => where.roomNumber === "999" ? null : { id: "r1", isActive: true });
    const res = await app.inject({ method: "POST", url: "/api/ops/tablets/expected", headers: admin, payload: { items: [
      { roomNumber: "201", serial: "dmpx 1234" }, { roomNumber: "202", serial: "DMPX1234" }, { roomNumber: "999", serial: "DMPX9999" }, { roomNumber: "203", serial: "?" },
    ] } });
    expect(res.json()).toMatchObject({ added: 1, errors: [{ row: 2, message: expect.stringContaining("305") }, { row: 3 }, { row: 4 }] });
    expect(roomTablet.upsert).toHaveBeenCalledTimes(1);
    expect(roomTablet.upsert.mock.calls[0][0]).toMatchObject({ where: { roomId: "r1" }, update: { serial: "DMPX1234", setupUntil: expect.any(Date) } });
    expect(roomTablet.upsert.mock.calls[0][0].update).not.toHaveProperty("tokenHash");
    await app.close();
  });
});
