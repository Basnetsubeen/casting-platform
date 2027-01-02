import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerBookings, remind, timesOn } from "../src/guest-services/bookings.js";
import { registerTablets } from "../src/tablets.js";
import { registerTvRoom } from "../src/guest-services/room-state.js";
import { hashToken } from "../src/guest-services/token.js";
import { bearer, buildTestApp } from "./helpers.js";

describe("the times of a day", () => {
  const spa = { minutes: 60, opens: 9 * 60, closes: 12 * 60 + 30, days: [1, 2, 3, 4, 5] };
  const list = (b: typeof spa, d: Date) => timesOn(b, d).map((x) => x.getHours() + ":" + x.getMinutes());
  it("start one after another, and each ends before closing", () => {
    expect(list(spa, new Date(2027, 0, 4))).toEqual(["9:0", "10:0", "11:0"]); // a Monday
    expect(list(spa, new Date(2027, 0, 3))).toEqual([]);
    expect(list({ ...spa, closes: 9 * 60 + 59 }, new Date(2027, 0, 4))).toEqual([]);
  });
});

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL;
describe.skipIf(!url)("bookings, on PostgreSQL", () => {
  let db: PrismaClient, t: Awaited<ReturnType<typeof buildTestApp>>, desk: Record<string, string>, spa: string;
  const tag = "B" + Date.now().toString(36), token = (n: number) => String(n).repeat(64), number = (n: number) => tag + n;
  const req = (method: string, path: string, payload?: object, headers: Record<string, string> = desk) => t.app.inject({ method: method as "GET", url: path, headers, payload });
  const tv = (n: number) => ({ "x-room-tv": token(n) });
  const state = async (n: number) => (await req("GET", "/api/tv/room", undefined, tv(n))).json();
  const act = async (n: number, command: object) => req("POST", "/api/tv/room/actions", { stay: (await state(n)).stay, command }, tv(n));
  const times = async (n: number) => (await req("GET", "/api/tv/room/times/" + spa, undefined, tv(n))).json() as { day: string; times: { at: string; time: string; left: number }[] }[];
  const base = { name: tag, about: "An hour", minutes: 60, opens: 0, closes: 1440, days: [0, 1, 2, 3, 4, 5, 6], places: 2, most: 2, ahead: 3, notice: 0, isActive: true };
  const tomorrow = async (n = 1) => (await times(n))[1].times[10].at;

  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    db = new PrismaClient({ datasourceUrl: url });
    const money = async () => ({ currency: "USD", posts: false });
    t = await buildTestApp((app) => { app.decorate("wifi", {} as never); app.decorate("reconciler", {} as never); registerTvRoom(app, db, money); registerBookings(app, db); registerTablets(app, db, money); });
    desk = bearer((await t.tokenFor("FRONT_DESK")).token);
  });
  const clear = async () => { await db.bookable.deleteMany({ where: { name: { startsWith: tag } } }); await db.room.deleteMany({ where: { roomNumber: { startsWith: tag } } }); };
  beforeEach(async () => {
    await clear();
    for (const n of [1, 2, 3]) await db.room.create({ data: { roomNumber: number(n), chromecastIp: "", pairingCode: "0000", pairingCodeUntil: new Date(), guestDisplayName: "Ada", reservationId: number(n), guestLanguage: n === 1 ? "GE" : null, tvs: { create: [{ label: "TV", tokenHash: hashToken(token(n)) }] } } });
    spa = (await req("POST", "/api/ops/bookables", base)).json().id;
  });
  afterAll(async () => { await clear(); await t.app.close(); await db.$disconnect(); });

  it("lets a guest book a free time from the TV, see it and take it back", async () => {
    expect((await state(1)).bookables).toEqual([{ id: spa, name: tag, about: "An hour", minutes: 60, most: 2 }]);
    const at = await tomorrow();
    expect((await act(1, { type: "book", bookableId: spa, at, people: 2 })).statusCode).toBe(200);
    const [mine] = (await state(1)).bookings;
    expect(mine).toMatchObject({ name: tag, at, people: 2 });
    expect((await state(2)).bookings).toEqual([]);
    expect((await times(2))[1].times.map((x) => x.at)).not.toContain(at); // full
    // Somebody else's can't be taken back.
    expect((await act(2, { type: "cancel-booking", id: mine.id })).statusCode).toBe(409);
    expect((await act(1, { type: "cancel-booking", id: mine.id })).statusCode).toBe(200);
    expect((await state(1)).bookings).toEqual([]);
  });

  it("works the same on the room iPad", async () => {
    const room = await db.room.findUniqueOrThrow({ where: { roomNumber: number(1) } }), secret = "ab".repeat(32), headers = { cookie: "hotelTablet=" + secret };
    await db.roomTablet.create({ data: { roomId: room.id, tokenHash: hashToken(secret), stay: room.stayId } });
    const ipad = async (method: string, path: string, command?: object) => req(method, "/api/tablet" + path, command && { stay: (await db.roomTablet.findUniqueOrThrow({ where: { roomId: room.id } })).stay, command }, headers);
    const free = (await ipad("GET", "/times/" + spa)).json(), at = free[1].times[10].at;
    expect((await req("GET", "/api/tablet/times/" + spa, undefined, {})).statusCode).toBe(401);
    expect((await ipad("POST", "/actions", { type: "book", bookableId: spa, at, people: 1 })).statusCode).toBe(200);
    expect((await ipad("POST", "/actions", { type: "book", bookableId: spa, at, people: 1 })).json().message).toBe("You have booked this time already.");
    const [mine] = (await state(1)).bookings; // the TV knows it too
    expect(mine).toMatchObject({ at, people: 1 });
    expect((await ipad("POST", "/actions", { type: "cancel-booking", id: mine.id })).statusCode).toBe(200);
    expect((await ipad("POST", "/actions", { type: "cancel-booking", id: mine.id })).statusCode).toBe(409);
  });

  it("never gives the last place twice, even when rooms ask at the same moment", async () => {
    const at = await tomorrow(), all = await Promise.all([1, 2, 3].map((n) => act(n, { type: "book", bookableId: spa, at, people: 1 })));
    expect(all.map((r) => r.statusCode).sort()).toEqual([200, 200, 409]);
    expect(await db.booking.count({ where: { bookableId: spa } })).toBe(2);
  });

  it("refuses a time that isn't offered, too many people, a closed offer and a sixth booking", async () => {
    const day = (await times(1))[1].times, at = day[10].at, book = (more: object) => act(1, { type: "book", bookableId: spa, at, people: 1, ...more });
    for (const bad of [{ people: 3 }, { at: new Date(Date.parse(at) + 60_000).toISOString() }, { at: new Date(Date.now() - 3600_000).toISOString() }, { at: new Date(Date.now() + 9 * 86_400_000).toISOString() }, { bookableId: "nope" }])
      expect((await book(bad)).statusCode, JSON.stringify(bad)).toBe(409);
    expect((await book({ people: 0 })).statusCode).toBe(400);
    for (let i = 0; i < 5; i++) expect((await book({ at: day[10 + i].at })).statusCode).toBe(200);
    expect((await book({ at: day[16].at })).statusCode).toBe(409);
    await req("PUT", "/api/ops/bookables/" + spa, { ...base, isActive: false });
    expect((await state(2)).bookables).toEqual([]);
    expect((await act(2, { type: "book", bookableId: spa, at: day[20].at, people: 1 })).statusCode).toBe(409);
  });

  it("offers nothing after the guest has left, and keeps the notice", async () => {
    const now = new Date();
    await db.room.update({ where: { roomNumber: number(1) }, data: { guestDeparture: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 23, 59, 59) } });
    expect((await times(1)).length).toBeLessThanOrEqual(2);
    await req("PUT", "/api/ops/bookables/" + spa, { ...base, notice: 1440 });
    for (const d of await times(2)) for (const x of d.times) expect(Date.parse(x.at)).toBeGreaterThanOrEqual(now.getTime() + 1440 * 60_000);
  });

  it("follows a guest to another room, and is gone for the next guest", async () => {
    await act(1, { type: "book", bookableId: spa, at: await tomorrow(), people: 1 });
    await db.room.update({ where: { roomNumber: number(1) }, data: { reservationId: null, stayId: tag + "-next" } });
    await db.room.update({ where: { roomNumber: number(2) }, data: { reservationId: number(1), stayId: tag + "-moved" } });
    await db.roomTv.updateMany({ where: { room: { roomNumber: { startsWith: tag } } }, data: { resetId: null } }); // both TVs reset, as they do between guests
    expect((await state(1)).bookings).toEqual([]);
    expect((await state(2)).bookings).toHaveLength(1);
    expect((await req("GET", "/api/ops/bookings")).json().find((b: { what: string }) => b.what === tag)).toMatchObject({ room: number(2), people: 1 });
  });

  it("lets staff book for a room or for someone else, and tells the guest in their language when they cancel", async () => {
    const at = await tomorrow(), post = (body: object) => req("POST", "/api/ops/bookings", { bookableId: spa, at, people: 1, ...body });
    expect((await post({ room: number(1) })).statusCode).toBe(201);
    expect((await post({ label: "Private party" })).statusCode).toBe(201);
    expect((await post({ label: "One too many" })).statusCode).toBe(409);
    expect((await post({})).statusCode).toBe(400);
    expect((await post({ room: tag + "99" })).statusCode).toBe(404);
    const rows = (await req("GET", "/api/ops/bookings")).json().filter((b: { what: string }) => b.what === tag);
    expect(rows.map((r: { room: string | null; label: string }) => r.room ?? r.label).sort()).toEqual([number(1), "Private party"].sort());
    for (const r of rows) expect((await req("DELETE", "/api/ops/bookings/" + r.id)).statusCode).toBe(204);
    const told = await db.roomMessage.findMany({ where: { room: { roomNumber: { startsWith: tag } } } });
    expect(told.map((m) => m.title)).toEqual(["Ihre Buchung wurde storniert"]);
    expect(told[0].body).toContain(tag);
  });

  it("reminds once, an hour before, in the guest's language, and not about what was booked just now", async () => {
    const at = new Date(Date.now() + 45 * 60_000), row = { bookableId: spa, at, minutes: 60, people: 1, source: "tv" };
    const r1 = await db.room.findUniqueOrThrow({ where: { roomNumber: number(1) } }), r2 = await db.room.findUniqueOrThrow({ where: { roomNumber: number(2) } });
    await db.booking.create({ data: { ...row, roomNumber: number(1), stayId: r1.stayId, createdAt: new Date(Date.now() - 5 * 3600_000) } });
    await db.booking.create({ data: { ...row, roomNumber: number(2), stayId: r2.stayId } });
    await Promise.all([remind(db), remind(db)]); await remind(db);
    const told = await db.roomMessage.findMany({ where: { room: { roomNumber: { startsWith: tag } } } });
    expect(told.map((m) => [m.roomId, m.title])).toEqual([[r1.id, "Erinnerung: " + tag]]);
  });

  it("checks what staff enter, and keeps an offer that guests have booked", async () => {
    for (const bad of [{ minutes: 0 }, { closes: 0, opens: 60 }, { days: [7] }, { days: [] }, { most: 3 }, { name: " " }, { opens: 0, closes: 30 }])
      expect((await req("POST", "/api/ops/bookables", { ...base, ...bad })).statusCode, JSON.stringify(bad)).toBe(400);
    await act(1, { type: "book", bookableId: spa, at: await tomorrow(), people: 1 });
    expect((await req("DELETE", "/api/ops/bookables/" + spa)).statusCode).toBe(409);
    expect((await req("GET", "/api/ops/bookables", undefined, {})).statusCode).toBe(401);
  });
});
