import { PrismaClient, type Room } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cleaningOf, registerHousekeeping } from "../src/guest-services/housekeeping.js";
import { registerGuestMessages } from "../src/guest-services/messages.js";
import { registerTvRoom } from "../src/guest-services/room-state.js";
import { hashToken } from "../src/guest-services/token.js";
import { PrismaTvStore } from "../src/tv/store.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL;

it("asks for cleaning after a guest left and each morning of a stay", () => {
  const now = new Date(2026, 11, 30, 15), room = (r: Partial<Room>) => ({ isActive: true, guestDisplayName: null, reservationId: null, guestDeparture: null, stayId: "a", cleaningStay: "a", cleaning: "INSPECTED", cleaningAt: new Date(2026, 11, 28), ...r }) as Room;
  expect(cleaningOf(room({ cleaning: null }), now)).toBe(null);
  expect(cleaningOf(room({}), now)).toBe("INSPECTED"); // Empty since: still clean.
  expect(cleaningOf(room({ stayId: "b" }), now)).toBe("DIRTY");
  const guest = { guestDisplayName: "Ada", guestDeparture: new Date(2027, 0, 9) };
  expect(cleaningOf(room(guest), now)).toBe("DIRTY");
  expect(cleaningOf(room({ ...guest, cleaningAt: new Date(2026, 11, 30, 10), stayId: "b" }), now)).toBe("INSPECTED");
  // Their time is up, but nobody checked them out.
  expect(cleaningOf(room({ guestDisplayName: "Ada", guestDeparture: new Date(2020, 0, 2), cleaningAt: new Date(2020, 0, 1) }), now)).toBe("DIRTY");
});

describe.skipIf(!url)("housekeeping, group albums and TV speed on PostgreSQL", () => {
  let db: PrismaClient, t: Awaited<ReturnType<typeof buildTestApp>>, desk: Record<string, string>, viewer: Record<string, string>, clock = 0, work: ReturnType<typeof registerHousekeeping>;
  const tag = "H" + Date.now().toString(36), token = "5e".repeat(32), h = { "x-room-tv": token };
  let told: { room: string; code: number; by: string }[] = [], link: boolean | null = true, soda: string;
  const req = (method: string, path: string, payload?: object, headers = desk) => t.app.inject({ method: method as "GET", url: path, headers, payload });

  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    db = new PrismaClient({ datasourceUrl: url });
    const money = async () => ({ currency: "AUD", posts: true });
    t = await buildTestApp((app) => { registerTvRoom(app, db, money); registerGuestMessages(app, db); work = registerHousekeeping(app, db, money, async (s) => { if (link) told.push(s); return link; }, () => Date.now() + clock); });
    desk = bearer((await t.tokenFor("FRONT_DESK")).token); viewer = bearer((await t.tokenFor("VIEWER")).token);
    await db.room.create({ data: { roomNumber: tag, chromecastIp: "", pairingCode: "0000", pairingCodeUntil: new Date(), guestDisplayName: "Ada", reservationId: "R1", tvs: { create: { label: "TV", tokenHash: hashToken(token) } } } });
    soda = (await db.hotelMenu.create({ data: { name: tag, minibar: true, items: { create: { name: "Soda", priceCents: 400 } } }, include: { items: true } })).items[0].id;
  });
  afterAll(async () => {
    await db.roomOrder.deleteMany({ where: { room: { roomNumber: tag } } }); await db.wifiCharge.deleteMany({ where: { roomNumber: tag } }); await db.hotelMenu.deleteMany({ where: { name: tag } });
    await db.room.deleteMany({ where: { roomNumber: tag } }); await db.guestGroup.deleteMany({ where: { name: tag } }); await db.mediaGallery.deleteMany({ where: { title: tag } }); await db.housekeeper.deleteMany({ where: { name: { startsWith: tag } } });
    await t.app.close(); await db.$disconnect();
  });

  it("lets a housekeeper sign in on the room's TV and say what was done", async () => {
    expect((await req("POST", "/api/ops/housekeepers", { name: tag, pin: "240816" }, viewer)).statusCode).toBe(403);
    expect((await req("POST", "/api/ops/housekeepers", { name: tag, pin: "111111" })).statusCode).toBe(400);
    const maid = (await req("POST", "/api/ops/housekeepers", { name: tag, pin: "240816" })).json().id;
    expect((await req("POST", "/api/ops/housekeepers", { name: tag + "2", pin: "240816" })).statusCode).toBe(409);
    expect((await req("GET", "/api/ops/housekeeping")).body).not.toMatch(/pinHash|240816|Ada/);
    expect((await req("POST", "/api/tv/housekeeping/enter", { pin: "240816" }, {})).statusCode).toBe(401);
    expect((await req("POST", "/api/tv/housekeeping/enter", { pin: "240817" }, h)).statusCode).toBe(403);
    const inside = (await req("POST", "/api/tv/housekeeping/enter", { pin: "240816" }, h)).json();
    expect(inside).toMatchObject({ room: tag, occupied: true, state: null, name: tag, items: expect.arrayContaining([expect.objectContaining({ name: "Soda" })]), refill: null });
    expect(JSON.stringify(inside)).not.toContain("Ada");
    const act = (command: object, key = inside.token) => req("POST", "/api/tv/housekeeping", { token: key, command }, h);
    expect((await act({ type: "state", state: "CLEAN" }, "made-up")).statusCode).toBe(403);
    expect((await act({ type: "state", state: "CLEAN" })).json().state).toBe("CLEAN");
    // What is missing goes on the bill and on the list to put back.
    const after = (await act({ type: "minibar", lines: [{ id: soda, qty: 2 }] })).json();
    expect(after.refill.items).toEqual([{ name: "Soda", qty: 2 }]);
    expect(await db.wifiCharge.findMany({ where: { roomNumber: tag } })).toMatchObject([{ amountCents: 800, state: "WAITING" }]);
    expect((await act({ type: "refilled", until: after.refill.until })).json().refill).toBe(null);
    expect((await act({ type: "refilled", until: after.refill.until })).statusCode).toBe(409);
    expect((await req("GET", "/api/ops/housekeeping")).json().rooms.find((r: { room: string }) => r.room === tag)).toMatchObject({ state: "CLEAN", by: tag, occupied: true, refill: 0 });
    // The property system hears it once, also when it was away at first.
    link = false; await work.round(); expect(told).toEqual([]);
    link = true; await work.round(); await work.round(); expect(told).toEqual([{ room: tag, code: 4, by: tag }]);
    clock = 11 * 60_000; expect((await act({ type: "state", state: "DIRTY" })).statusCode).toBe(403); clock = 0;
    // Someone who no longer works here is out at once.
    const again = (await req("POST", "/api/tv/housekeeping/enter", { pin: "240816" }, h)).json().token;
    await req("DELETE", "/api/ops/housekeepers/" + maid);
    expect((await act({ type: "state", state: "DIRTY" }, again)).statusCode).toBe(403);
    for (let i = 0; i < 4; i++) await req("POST", "/api/tv/housekeeping/enter", { pin: "240818" }, h);
    expect((await req("POST", "/api/tv/housekeeping/enter", { pin: "240816" }, h)).statusCode).toBe(429);
  });

  it("shows a group's pictures to its rooms only, and never in the gallery", async () => {
    const pic = (await db.mediaGallery.create({ data: { title: tag, url: "/media/files/x" + tag, type: "IMAGE", uploaded: true } })).id;
    const store = new PrismaTvStore(db), gallery = async () => (await store.content()).gallery.some((g) => g.id === pic);
    expect(await gallery()).toBe(true);
    const id = (await req("POST", "/api/ops/guest-groups", { name: tag, rooms: [tag] })).json().id, album = async () => (await req("GET", "/api/tv/room", undefined, h)).json().album;
    expect(await album()).toBe(null);
    expect((await req("PUT", `/api/ops/guest-groups/${id}/pictures`, { pictures: ["gone"] })).statusCode).toBe(400);
    expect((await req("PUT", `/api/ops/guest-groups/${id}/pictures`, { pictures: [pic] })).statusCode).toBe(200);
    expect(await album()).toMatchObject({ name: tag, pictures: [{ id: pic }] });
    expect(await gallery()).toBe(false);
    // The next guest in this room isn't part of the group.
    await db.room.update({ where: { roomNumber: tag }, data: { reservationId: "R2", guestDisplayName: "Bo" } });
    expect(await album()).toBe(null);
    await req("DELETE", "/api/ops/guest-groups/" + id);
    expect(await gallery()).toBe(false);
  });

  it("measures a TV's connection and keeps the result", async () => {
    expect((await req("GET", "/api/tv/speed", undefined, {})).statusCode).toBe(401);
    const r = await req("GET", "/api/tv/speed", undefined, h);
    expect([r.statusCode, r.rawPayload.length, r.headers["cache-control"]]).toEqual([200, 40_000_000, "no-store"]);
    expect((await req("POST", "/api/tv/speed", { mbps: 93.44 }, h)).statusCode).toBe(204);
    expect(await db.roomTv.findFirst({ where: { room: { roomNumber: tag } } })).toMatchObject({ speedMbps: 93.4 });
    for (let i = 0; i < 6; i++) await req("GET", "/api/tv/speed", undefined, h);
    expect((await req("GET", "/api/tv/speed", undefined, h)).statusCode).toBe(429);
  });
});
