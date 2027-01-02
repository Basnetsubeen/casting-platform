import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { requireSignedIn } from "../src/auth.js";
import { registerRoomPhone } from "../src/guest-services/room-phone.js";
import { registerTvRoom } from "../src/guest-services/room-state.js";
import { hashToken } from "../src/guest-services/token.js";
import { bearer, buildTestApp } from "./helpers.js";

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL;

describe.skipIf(!url)("the guest’s own phone on PostgreSQL", () => {
  let db: PrismaClient, t: Awaited<ReturnType<typeof buildTestApp>>, admin: Record<string, string>, clock = 0;
  let room: { id: string; stayId: string }, club: string, towels: string;
  const tag = "P" + Date.now().toString(36), secret = "cd".repeat(32), GUEST = "10.10.20.8";
  const cash = async () => ({ currency: "AUD", posts: true });
  const req = (method: string, path: string, payload?: object, headers: Record<string, string> = {}, remoteAddress?: string) =>
    t.app.inject({ method: method as "GET", url: path, headers, payload, remoteAddress });
  const turn = (on: boolean, who = admin) => req("PUT", "/api/ops/orders/phone", { on }, who);
  const onTv = async () => (await req("GET", "/api/tv/room/phone", undefined, { "x-room-tv": secret })).json();
  const join = (code: string, ip = GUEST) => req("POST", "/api/room-phone/join", { code }, {}, ip);
  const phone = async () => bearer((await join((await onTv()).code)).json().token);
  const act = (who: Record<string, string>, command: object) => req("POST", "/api/room-phone/actions", { command }, who, GUEST);
  const see = (who: Record<string, string>) => req("GET", "/api/room-phone", undefined, who, GUEST);

  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    db = new PrismaClient({ datasourceUrl: url });
    t = await buildTestApp((app) => {
      registerTvRoom(app, db, cash);
      registerRoomPhone(app, db, cash, () => Date.now() + clock);
      app.get("/api/staff-only", { preHandler: requireSignedIn }, async () => ({ ok: true }));
    });
    admin = bearer((await t.tokenFor("ADMINISTRATOR")).token);
    club = (await db.hotelMenu.create({ data: { name: tag, ordering: true, items: { create: { name: "Club", priceCents: 1850 } } }, include: { items: true } })).items[0].id;
    towels = (await db.requestOption.create({ data: { title: tag + " towels" } })).id;
  });
  beforeEach(async () => {
    clock = 0;
    await db.room.deleteMany({ where: { roomNumber: tag } });
    room = await db.room.create({ data: { roomNumber: tag, chromecastIp: "", pairingCode: "0000", pairingCodeUntil: new Date(), guestDisplayName: "Ada Secret", reservationId: "R1", tvs: { create: { label: "TV", tokenHash: hashToken(secret) } } } });
    expect((await turn(true)).statusCode).toBe(204);
  });
  afterAll(async () => {
    await db.room.deleteMany({ where: { roomNumber: tag } });
    await db.hotelMenu.deleteMany({ where: { name: tag } });
    await db.requestOption.deleteMany({ where: { id: towels } });
    await db.siteConfig.deleteMany({ where: { id: "room-phone" } });
    await t.app.close(); await db.$disconnect();
  });

  it("orders, asks and takes back from the phone, and the TV shows it too", async () => {
    const me = await phone(), first = await see(me);
    expect(first.statusCode).toBe(200); expect(first.headers["cache-control"]).toBe("no-store");
    expect(first.json()).toMatchObject({ room: tag, occupied: true, currency: "AUD", orders: [], requests: [] });
    expect(first.json().menus.find((m: { name: string }) => m.name === tag)).toMatchObject({ open: true, items: [{ id: club, priceCents: 1850 }] });
    expect(first.json().options).toContainEqual({ id: towels, title: tag + " towels" });
    // A phone is easier to pick up than a TV: it never shows who is staying.
    expect(first.body).not.toContain("Ada");
    expect((await act(me, { type: "order", lines: [{ id: club, qty: 1 }], totalCents: 1850 })).json()).toEqual({ ok: true });
    expect((await act(me, { type: "request", optionId: towels })).statusCode).toBe(200);
    expect((await act(me, { type: "write", text: "Feather-free pillow please" })).statusCode).toBe(200);
    expect(await db.roomOrder.findFirst({ where: { roomId: room.id } })).toMatchObject({ source: "phone", stayId: room.stayId, reservationId: "R1" });
    expect((await db.roomRequest.findMany({ where: { roomId: room.id } })).map((r) => r.source)).toEqual(["phone", "phone"]);
    const tv = (await req("GET", "/api/tv/room", undefined, { "x-room-tv": secret })).json();
    expect([tv.orders.length, tv.requests.length]).toEqual([1, 2]);
    expect((await act(me, { type: "cancel-order", id: tv.orders[0].id })).statusCode).toBe(200);
    expect((await act(me, { type: "cancel", id: tv.requests[0].id })).statusCode).toBe(200);
    expect((await see(me)).json()).toMatchObject({ orders: [{ state: "CANCELLED" }], requests: [{}] });
  });

  it("keeps one code on the TV, and lets go of it after ten minutes", async () => {
    const { code } = await onTv();
    expect((await onTv()).code).toBe(code);
    clock = 6 * 60_000;
    const next = (await onTv()).code;
    expect(next).not.toBe(code);
    // Scanned just before the TV changed it.
    expect((await join(code)).statusCode).toBe(200);
    clock = 11 * 60_000;
    expect((await join(code)).statusCode).toBe(401);
    expect((await join(next)).statusCode).toBe(200);
  });

  it("ends with the stay, for the code and for every phone", async () => {
    const me = await phone(), { code } = await onTv();
    await db.room.update({ where: { id: room.id }, data: { stayId: crypto.randomUUID(), guestDisplayName: "Next" } });
    expect((await join(code)).statusCode).toBe(401);
    expect((await see(me)).statusCode).toBe(401);
    expect((await act(me, { type: "order", lines: [{ id: club, qty: 1 }], totalCents: 1850 })).statusCode).toBe(401);
    expect(await db.roomOrder.count({ where: { roomId: room.id } })).toBe(0);
    await db.room.update({ where: { id: room.id }, data: { guestDisplayName: null, reservationId: null } });
    expect(await onTv()).toEqual({ on: true, code: null });
  });

  it("gives a phone nothing but this room’s orders and requests", async () => {
    const me = await phone();
    for (const command of [{ type: "reset-casting", expiresAt: new Date().toISOString() }, { type: "read", id: "m" }, { type: "wake", at: null }, { type: "survey", surveyId: "s", answers: [5] }])
      expect((await act(me, command)).statusCode, command.type).toBe(400);
    expect((await req("GET", "/api/staff-only", undefined, me)).statusCode).toBe(401);
    expect((await see(admin)).statusCode).toBe(401);
    expect((await see({})).statusCode).toBe(401);
    // Signed by us, for something else.
    expect((await see(bearer(t.app.jwt.sign({ room: room.id, stay: room.stayId, scope: "cast:proxy" })))).statusCode).toBe(401);
  });

  it("shows the code only on the room’s own TV, and stops guessing", async () => {
    expect((await req("GET", "/api/tv/room/phone", undefined, { "x-room-tv": secret }, GUEST)).statusCode).toBe(403);
    expect((await req("GET", "/api/tv/room/phone")).statusCode).toBe(401);
    const guesser = "10.10.20.66";
    for (let i = 0; i < 10; i++) expect((await join("x".repeat(22), guesser)).statusCode).toBe(401);
    expect((await join((await onTv()).code, guesser)).statusCode).toBe(429);
    expect((await join((await onTv()).code)).statusCode).toBe(200);
  });

  it("is off until the hotel turns it on, and off at once when it turns it off", async () => {
    const me = await phone(), { code } = await onTv(), desk = bearer((await t.tokenFor("FRONT_DESK")).token);
    expect((await turn(false, desk)).statusCode).toBe(403);
    expect((await turn(false)).statusCode).toBe(204);
    expect((await req("GET", "/api/ops/orders/phone", undefined, desk)).json()).toEqual({ on: false });
    expect(await onTv()).toEqual({ on: false });
    expect([(await join(code)).statusCode, (await see(me)).statusCode, (await act(me, { type: "write", text: "hi" })).statusCode]).toEqual([403, 403, 403]);
    await db.siteConfig.deleteMany({ where: { id: "room-phone" } });
    expect(await onTv()).toEqual({ on: false });
  });
});
