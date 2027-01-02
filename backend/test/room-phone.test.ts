import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { requireSignedIn } from "../src/auth.js";
import { registerGuestTexts, sendTexts } from "../src/guest-services/guest-texts.js";
import { registerRoomPhone } from "../src/guest-services/room-phone.js";
import { registerTvRoom } from "../src/guest-services/room-state.js";
import { hashToken } from "../src/guest-services/token.js";
import { registerTextCodes, type SendText } from "../src/text-codes.js";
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

const ACCOUNT = { on: true, account: "AC" + "0".repeat(32), key: "SK" + "1".repeat(32), secret: "s".repeat(32), from: "+61400000000", countries: ["AU"], perDay: 50 };
describe.skipIf(!url)("reception’s messages by text on PostgreSQL", () => {
  let db: PrismaClient, t: Awaited<ReturnType<typeof buildTestApp>>, admin: Record<string, string>, desk: Record<string, string>;
  let room: { id: string; stayId: string }, me: Record<string, string>, sent: { to: string; text: string }[], answer: Awaited<ReturnType<SendText>>, n = 0;
  const tag = "T" + Date.now().toString(36), secret = "ef".repeat(32), NUMBER = "+61412345";
  const req = (method: string, path: string, payload?: object, headers = me) => t.app.inject({ method: method as "GET", url: path, headers, payload });
  const mobile = () => "0412 345 " + String(n).padStart(3, "0"), whole = () => NUMBER + String(n).padStart(3, "0");
  const ask = (number = mobile()) => req("POST", "/api/room-phone/texts", { country: "AU", number });
  const enter = (code: string) => req("POST", "/api/room-phone/texts/code", { code });
  const join = async () => { expect((await ask()).statusCode).toBe(204); expect((await enter(/\b(\d{6})\b/.exec(sent.at(-1)!.text)![1])).statusCode).toBe(204); sent.length = 0; };
  const write = (title: string, body = "Your taxi is here.", choices: string[] = []) => db.roomMessage.create({ data: { roomId: room.id, title, body, choices, sentBy: "desk" } });
  const pass = (now?: Date) => sendTexts(t.app, db, now);

  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    db = new PrismaClient({ datasourceUrl: url });
    t = await buildTestApp((app) => {
      registerTextCodes(app, db, async (_s, to, text) => { sent.push({ to, text }); return answer; });
      registerRoomPhone(app, db, async () => ({ currency: "AUD", posts: true }));
      registerGuestTexts(app, db);
    });
    admin = bearer((await t.tokenFor("ADMINISTRATOR")).token); desk = bearer((await t.tokenFor("FRONT_DESK")).token);
  });
  beforeEach(async () => {
    n++; sent = []; answer = { ok: true };
    await db.room.deleteMany({ where: { roomNumber: tag } });
    for (const [id, payload] of [["text-codes", ACCOUNT], ["guest-texts", { on: true }], ["room-phone", { on: true }]] as const) await db.siteConfig.upsert({ where: { id }, create: { id, payload }, update: { payload } });
    room = await db.room.create({ data: { roomNumber: tag, chromecastIp: "", pairingCode: "0000", pairingCodeUntil: new Date(), guestDisplayName: "Ada Secret", reservationId: "R1", tvs: { create: { label: "TV", tokenHash: hashToken(secret) } } } });
    const { code } = (await req("GET", "/api/tv/room/phone", undefined, { "x-room-tv": secret })).json();
    me = bearer((await req("POST", "/api/room-phone/join", { code }, {})).json().token);
  });
  afterAll(async () => {
    await db.room.deleteMany({ where: { roomNumber: tag } });
    await db.siteConfig.deleteMany({ where: { id: { in: ["text-codes", "guest-texts", "room-phone"] } } });
    await t.app.close(); await db.$disconnect();
  });

  it("go to a number its owner confirmed, once each", async () => {
    expect((await req("GET", "/api/room-phone")).json().texts).toMatchObject({ number: null, countries: [{ iso: "AU", dial: "61" }] });
    await write("Before", "Sent before the guest asked for texts.");
    await join();
    const seen = await req("GET", "/api/room-phone");
    expect(seen.json().texts.number).toBe("•••• " + whole().slice(-3)); expect(seen.body).not.toContain(whole());
    await write("Taxi"); await write("Dinner", "Table at 7?", ["Yes", "No"]);
    expect(await pass()).toBe(2); expect(await pass()).toBe(0);
    expect(sent.map((s) => s.to)).toEqual([whole(), whole()]);
    expect(sent[0].text).toContain("Taxi\nYour taxi is here."); expect(sent[1].text).toContain("Answer on your room TV.");
  });
  it("aren’t sent to a number nobody confirmed, or after a wrong code", async () => {
    await ask(); sent.length = 0;
    const wrong = await enter("000000"); // one in a million that it is right
    expect(wrong.statusCode).toBe(400);
    await write("Taxi");
    expect(await pass()).toBe(0); expect(await db.guestText.count({ where: { roomId: room.id } })).toBe(0);
    expect((await req("POST", "/api/room-phone/texts", { country: "AU", number: mobile() }, {})).statusCode).toBe(401);
    expect((await ask("+44 7700 900123")).statusCode).toBe(400);
  });
  it("end with the stay, and the number is deleted", async () => {
    await join(); await write("Taxi");
    await db.room.update({ where: { id: room.id }, data: { stayId: "next-" + tag, guestDisplayName: "Next Guest" } });
    await write("For the next guest");
    expect(await pass()).toBe(0); expect(sent).toEqual([]);
    expect(await db.guestText.count({ where: { roomId: room.id } })).toBe(0);
  });
  it("stop when the guest says so, on the page or by answering STOP", async () => {
    await join();
    expect((await req("DELETE", "/api/room-phone/texts")).statusCode).toBe(204);
    await write("Taxi"); expect(await pass()).toBe(0);
    expect(await db.guestText.count({ where: { roomId: room.id } })).toBe(0);
    n += 500; await join(); answer = { ok: false, status: 400, code: 21610 };
    await write("Taxi"); expect(await pass()).toBe(0);
    expect(await db.guestText.count({ where: { roomId: room.id } })).toBe(0); n -= 500;
  });
  it("are short, and never late", async () => {
    await join();
    await write("Long", "x".repeat(700)); await pass();
    expect(sent[0].text.length).toBeLessThanOrEqual(320); expect(sent[0].text).toContain("room TV");
    await write("Taxi");
    expect(await pass(new Date(Date.now() + 11 * 60_000))).toBe(0);
  });
  it("leave a fifth of the day’s texts for Wi-Fi codes", async () => {
    await join();
    const { today } = (await req("GET", "/api/wifi/texts", undefined, admin)).json();
    await db.siteConfig.update({ where: { id: "text-codes" }, data: { payload: { ...ACCOUNT, perDay: today + 1 } } });
    await write("Taxi"); expect(await pass()).toBe(0); expect(sent).toEqual([]);
    expect((await ask("0412 345 " + (700 + n))).statusCode).toBe(204);
  });
  it("need both switches, and only IT turns them on", async () => {
    expect((await req("PUT", "/api/ops/messages/texts", { on: false }, desk)).statusCode).toBe(403);
    await join(); await write("Taxi");
    expect((await req("GET", "/api/ops/messages/texts", undefined, desk)).json()).toEqual({ on: true, ready: true, rooms: 1 });
    expect((await req("PUT", "/api/ops/messages/texts", { on: false }, admin)).statusCode).toBe(204);
    expect(await pass()).toBe(0);
    expect((await req("GET", "/api/room-phone")).json().texts).toBeNull();
    expect((await ask()).statusCode).toBe(403);
    // Not "scan again": the phone would forget its room.
    await db.siteConfig.update({ where: { id: "room-phone" }, data: { payload: { on: false } } });
    expect((await ask()).statusCode).toBe(403);
    // Off means the numbers go too.
    expect(await db.guestText.count({ where: { roomId: room.id } })).toBe(0);
  });
});
