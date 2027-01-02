import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerBill } from "../src/guest-services/bill.js";
import { registerGuestMessages } from "../src/guest-services/messages.js";
import { registerOrders } from "../src/guest-services/orders.js";
import { registerTvRoom } from "../src/guest-services/room-state.js";
import { registerGuestStaffRoutes } from "../src/guest-services/staff-routes.js";
import { registerStayMessages, sendDue } from "../src/guest-services/stay-messages.js";
import { hashToken } from "../src/guest-services/token.js";
import { MemoryPmsStore } from "../src/pms/store.js";
import { bearer, buildTestApp, FakePmsClient } from "./helpers.js";

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL;

describe.skipIf(!url)("the guest's stay on the room TV, on PostgreSQL", () => {
  let db: PrismaClient, t: Awaited<ReturnType<typeof buildTestApp>>, desk: Record<string, string>, pms: FakePmsClient, room: { id: string; stayId: string }, menuId: string, water: string, soup: string;
  const store = new MemoryPmsStore(), tag = "S" + Date.now().toString(36), token = "cd".repeat(32), tv = { "x-room-tv": token };
  const req = (method: string, path: string, payload?: object, headers: Record<string, string> = tv) => t.app.inject({ method: method as "GET", url: path, headers, payload });
  const state = async () => (await req("GET", "/api/tv/room")).json();
  const act = (command: object) => req("POST", "/api/tv/room/actions", { stay: room.stayId, command });
  const leave = (balanceCents = 0) => req("POST", "/api/tv/room/check-out", { stay: room.stayId, balanceCents, currency: "USD" });
  const now = new Date(), day = (n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n, 23, 59, 59);
  const paid = { result: "ok" as const, items: [{ day: "2026-12-29", text: "Dinner", amountCents: 2500 }, { day: "2026-12-30", text: "Paid", amountCents: -2500 }], balanceCents: 0, currency: null, more: false };

  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    db = new PrismaClient({ datasourceUrl: url });
    const money = async () => ({ currency: "USD", posts: true });
    pms = new FakePmsClient();
    t = await buildTestApp((app) => {
      app.decorate("wifi", {} as never); app.decorate("reconciler", {} as never);
      registerTvRoom(app, db, money); registerOrders(app, db, money); registerBill(app, db, async () => "USD"); registerGuestStaffRoutes(app, db); registerGuestMessages(app, db); registerStayMessages(app, db);
    }, { pms: { client: pms, store } });
    desk = bearer((await t.tokenFor("FRONT_DESK")).token);
    const menu = await db.hotelMenu.create({ data: { name: tag, minibar: true, items: { create: [{ name: "Water", priceCents: 300 }] } }, include: { items: true } });
    const food = await db.hotelMenu.create({ data: { name: tag, ordering: true, items: { create: [{ name: "Soup", priceCents: 900 }] } }, include: { items: true } });
    menuId = menu.id; water = menu.items[0].id; soup = food.items[0].id;
  });
  beforeEach(async () => {
    await db.room.deleteMany({ where: { roomNumber: tag } });
    await db.wifiCharge.deleteMany({ where: { roomNumber: tag } });
    await db.stayMessage.deleteMany();
    room = await db.room.create({ data: { roomNumber: tag, chromecastIp: "", pairingCode: "0000", pairingCodeUntil: new Date(), guestDisplayName: "Ada", reservationId: tag, guestDeparture: day(0), tvs: { create: [{ label: "TV", tokenHash: hashToken(token) }] } } });
    store.saved = { ...store.saved, adapter: "fias", guestBill: "checkout" };
    pms.bills = []; pms.leaving = []; pms.leave = { result: "accepted" };
  });
  afterAll(async () => {
    await db.room.deleteMany({ where: { roomNumber: tag } }); await db.wifiCharge.deleteMany({ where: { roomNumber: tag } }); await db.hotelMenu.deleteMany({ where: { name: tag } }); await db.stayMessage.deleteMany();
    await t.app.close(); await db.$disconnect();
  });

  it("shows the bill only to a set-up TV with a guest, and only where the hotel allows it", async () => {
    pms.bills = [paid];
    const bill = (await req("GET", "/api/tv/room/bill")).json();
    expect(bill).toMatchObject({ balanceCents: 0, currency: "USD", canCheckOut: true, why: null });
    expect(bill.items).toHaveLength(2);
    expect((await req("GET", "/api/tv/room/bill", undefined, {})).statusCode).toBe(401);
    store.saved.guestBill = "off";
    expect((await req("GET", "/api/tv/room/bill")).statusCode).toBe(404);
    expect((await state()).bill).toBe("off");
    store.saved = { ...store.saved, guestBill: "checkout", adapter: "manual" };
    expect((await state()).bill).toBe("off");
  });
  it("throws the bill away when the guest left while the PMS was answering", async () => {
    pms.bill = async () => { await db.room.update({ where: { id: room.id }, data: { stayId: crypto.randomUUID() } }); return paid; };
    const r = await req("GET", "/api/tv/room/bill");
    pms.bill = FakePmsClient.prototype.bill;
    expect(r.statusCode).toBe(403);
    expect(r.body).not.toContain("Dinner");
  });
  it("checks out once, however many times it is pressed, and is done only when the PMS ends the stay", async () => {
    const both = await Promise.all([leave(), leave()]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(pms.leaving).toEqual([{ room: tag, reservationId: tag, balanceCents: 0 }]);
    expect((await state()).checkOut).toMatchObject({ state: "started" });
    const list = async () => (await req("GET", "/api/ops/check-outs", undefined, desk)).json().rows.find((r: { room: string }) => r.room === tag);
    expect(await list()).toMatchObject({ state: "started", needsYou: false });
    await db.roomCheckOut.updateMany({ where: { roomId: room.id }, data: { askedAt: new Date(Date.now() - 200_000) } });
    expect(await list()).toMatchObject({ state: "late", needsYou: true });
    expect((await state()).checkOut.text).toContain("ask reception");
    await db.room.update({ where: { id: room.id }, data: { stayId: crypto.randomUUID() } });
    expect(await list()).toMatchObject({ state: "done", needsYou: false });
    expect((await state()).checkOut).toBeNull();
  });
  it("lets the guest try again after a refusal, but never after a doubt", async () => {
    pms.leave = { result: "refused", reason: "balance" };
    expect((await leave()).json()).toMatchObject({ state: "refused", text: expect.stringContaining("changed") });
    pms.leave = { result: "unsure" };
    expect((await leave()).json().state).toBe("unsure");
    expect((await leave()).statusCode).toBe(409);
    expect(pms.leaving).toHaveLength(2);
  });
  it("is refused before the last day, for another stay, and while something is still to be billed", async () => {
    await db.room.update({ where: { id: room.id }, data: { guestDeparture: day(1) } });
    expect((await leave()).json().message).toContain("last day");
    await db.room.update({ where: { id: room.id }, data: { guestDeparture: day(0) } });
    expect((await req("POST", "/api/tv/room/check-out", { stay: "other", balanceCents: 0, currency: "USD" })).statusCode).toBe(409);
    await act({ type: "order", lines: [{ id: soup, qty: 1 }], totalCents: 900 });
    expect((await leave()).statusCode).toBe(409);
    pms.bills = [paid];
    expect((await req("GET", "/api/tv/room/bill")).json()).toMatchObject({ canCheckOut: false, pending: 1 });
    expect(pms.leaving).toEqual([]);
  });

  it("bills the minibar at once, apart from the kitchen, and lists it for refilling", async () => {
    expect((await act({ type: "order", lines: [{ id: water, qty: 2 }, { id: soup, qty: 1 }], totalCents: 1500 })).statusCode).toBe(200);
    expect(await db.roomOrder.findMany({ where: { roomId: room.id }, orderBy: { totalCents: "asc" }, select: { totalCents: true, state: true, minibar: true } }))
      .toEqual([{ totalCents: 600, state: "DELIVERED", minibar: true }, { totalCents: 900, state: "NEW", minibar: false }]);
    expect(await db.wifiCharge.findMany({ where: { roomNumber: tag }, select: { amountCents: true, state: true, reservationId: true } })).toEqual([{ amountCents: 600, state: "WAITING", reservationId: tag }]);
    const refill = async () => (await req("GET", "/api/ops/minibar", undefined, desk)).json().refill.find((r: { room: string }) => r.room === tag);
    const seen = await refill();
    expect(seen.items).toEqual([{ name: "Water", qty: 2 }]);
    await new Promise((r) => setTimeout(r, 5));
    await req("POST", "/api/ops/minibar", { room: tag, lines: [{ id: water, qty: 1 }] }, desk);
    expect((await req("POST", `/api/ops/minibar/${tag}/refilled`, { until: seen.until }, desk)).statusCode).toBe(204);
    expect((await refill()).items).toEqual([{ name: "Water", qty: 1 }]);
  });
  it("never bills or shows the next guest what the last one took", async () => {
    await db.room.update({ where: { id: room.id }, data: { guestDisplayName: null, reservationId: null } });
    expect((await req("POST", "/api/ops/minibar", { room: tag, lines: [{ id: water, qty: 1 }] }, desk)).statusCode).toBe(204);
    expect(await db.wifiCharge.findFirst({ where: { roomNumber: tag } })).toMatchObject({ state: "MANUAL", reservationId: null });
    await db.room.update({ where: { id: room.id }, data: { guestDisplayName: "Bob", reservationId: "R2" } });
    expect((await state()).orders).toEqual([]);
    expect((await req("POST", "/api/ops/minibar", { room: tag, lines: [{ id: soup, qty: 1 }] }, desk)).statusCode).toBe(409);
  });

  it("brings the guest's answer back to staff", async () => {
    expect((await req("POST", `/api/ops/rooms/${tag}/messages`, { title: "Your car", body: "Bring it now?", choices: ["Yes", "Later"] }, desk)).statusCode).toBe(200);
    const m = (await state()).messages[0];
    expect(m.choices).toEqual(["Yes", "Later"]);
    expect((await act({ type: "read", id: m.id, reply: "No" })).statusCode).toBe(400);
    expect((await act({ type: "read", id: m.id, reply: "Later" })).statusCode).toBe(200);
    expect((await req("GET", "/api/ops/message-answers", undefined, desk)).json().find((a: { room: string }) => a.room === tag)).toMatchObject({ reply: "Later" });
    await db.messageTemplate.deleteMany({ where: { name: tag } });
  });
  it("sends an automatic message once per stay and day", async () => {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 20, 30);
    await db.stayMessage.createMany({ data: [
      { name: "Leaving", moment: "LEAVING_DAY", atMinute: 20 * 60, title: "Goodbye {guest}", body: "x" }, { name: "Evening", moment: "EVENING", atMinute: 20 * 60, title: "Good night", body: "x" }, { name: "Off", moment: "LEAVING_DAY", atMinute: 20 * 60, title: "Off", body: "x", isActive: false }] });
    await db.room.update({ where: { id: room.id }, data: { guestDeparture: new Date(2100, 0, 1) } });
    const titles = async () => (await db.roomMessage.findMany({ where: { roomId: room.id } })).map((m) => m.title);
    await Promise.all([sendDue(db, at), sendDue(db, at)]); await sendDue(db, at);
    expect(await titles()).toEqual(["Good night"]);
  });
  it("keeps other languages with a template and an automatic message, and sends each guest theirs", async () => {
    const words = { de: { title: "Gute Nacht", body: "Schlafen Sie gut." } }, base = { title: "Good night", body: "Sleep well." };
    await db.room.update({ where: { id: room.id }, data: { guestLanguage: "GE", guestDeparture: new Date(2100, 0, 1) } });
    expect((await req("POST", "/api/ops/message-templates", { name: tag, ...base, words }, desk)).json().words).toEqual(words);
    await db.messageTemplate.deleteMany({ where: { name: tag } });
    expect((await req("GET", "/api/ops/guest-groups", undefined, desk)).json().languages.de).toBeGreaterThanOrEqual(1);
    expect((await req("POST", `/api/ops/rooms/${tag}/messages`, { ...base, words }, desk)).json().title).toBe("Gute Nacht");
    expect((await req("POST", "/api/ops/stay-messages", { name: "Night", moment: "EVENING", atMinute: 20 * 60, isActive: true, ...base, words }, desk)).statusCode).toBe(201);
    await sendDue(db, new Date(now.getFullYear(), now.getMonth(), now.getDate(), 20, 30));
    expect((await db.roomMessage.findMany({ where: { roomId: room.id } })).map((m) => m.title)).toEqual(["Gute Nacht", "Gute Nacht"]);
    for (const bad of [{ german: words.de }, { de: { title: "", body: "x" } }, { de: { title: "x" } }, { de: { ...words.de, more: 1 } }])
      expect((await req("POST", `/api/ops/rooms/${tag}/messages`, { ...base, words: bad }, desk)).statusCode, JSON.stringify(bad)).toBe(400);
  });
});
