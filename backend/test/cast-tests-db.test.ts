import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerCastTests } from "../src/cast-tests.js";
import { bearer, buildTestApp } from "./helpers.js";

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL, DAY = 86_400_000;

describe.skipIf(!url)("scheduled casting tests on PostgreSQL", () => {
  const db = new PrismaClient({ datasourceUrl: url });
  let now = new Date(2026, 11, 25, 9).getTime(), app: any, it_: any, desk: any, tests: ReturnType<typeof registerCastTests>, fails = "", ran: string[] = [];
  const last = new Map<string, number>();
  const devices = ["1", "2", "3", "4", "5", "6", "7", "8"].map((n) => ({ id: "d" + n, room: "CT" + n, live: n !== "3", casting: n === "4" }));
  const call = async (method: string, path: string) => {
    if (method === "GET") return { status: 200, body: { at:now, devices: devices.map((d) => ({ ...d, test: last.has(d.id) ? { at: last.get(d.id)! } : null })) } };
    const id = path.split("/").pop()!; ran.push(id); last.set(id, now);
    return { status: 200, body: fails ? { ok: false, step: fails } : { ok: true, step: null } };
  };
  const put = (payload: object, headers = it_) => app.inject({ method: "PUT", url: "/api/ops/cast-tests", headers, payload });
  const clean = async () => { await db.siteConfig.deleteMany({ where: { id: "cast-tests" } }); await db.room.deleteMany({ where: { roomNumber: { startsWith: "CT" } } }); };
  const minutes = async (n: number) => { for (let i = 0; i < n; i++) { await tests.run(); now += 60_000; } };
  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    await clean();
    for (const d of devices) await db.room.create({ data: { roomNumber: d.room, chromecastIp: "", pairingCode: "0" + d.id.slice(1) + "00", pairingCodeUntil: new Date(), ...(d.id === "d1" && { guestDisplayName: "Guest", reservationId: "r1" }),
      ...(d.id === "d2" && { castSessions: { create: { guestSessionId: "ct-session-000001", guestDeviceId: "ct-phone", expiresAt: new Date(now + DAY * 30) } } }) } as never });
    const built = await buildTestApp((a) => { tests = registerCastTests(a, db, call, () => now); });
    app = built.app; it_ = bearer((await built.tokenFor("IT_TECHNICIAN")).token); desk = bearer((await built.tokenFor("FRONT_DESK")).token);
  });
  afterAll(async () => { await clean(); await app?.close(); await db.$disconnect(); });

  it("does nothing until the hotel chooses the hours, and then keeps to them", async () => {
    now = new Date(2026, 11, 25, 12).getTime(); await tests.run();
    expect(ran).toEqual([]);
    expect((await put({ on: true, from: 660, to: 900, every: 1 }, desk)).statusCode).toBe(403);
    expect((await put({ on: true, from: 900, to: 660, every: 1 })).statusCode).toBe(400);
    expect((await put({ on: true, from: 660, to: 900, every: 1 })).statusCode).toBe(200);
    now = new Date(2026, 11, 25, 10, 59).getTime(); await tests.run();
    now = new Date(2026, 11, 25, 15).getTime(); await tests.run();
    expect(ran).toEqual([]);
  });
  it("tests empty rooms only, three at a time and once a day", async () => {
    now = new Date(2026, 11, 25, 11).getTime();
    expect((await app.inject({ url: "/api/ops/cast-tests", headers: desk })).json()).toMatchObject({ on: true, waiting: 4, held: false });
    await tests.run();
    expect(ran).toHaveLength(3);
    await minutes(5);
    expect(ran.sort()).toEqual(["d5", "d6", "d7", "d8"]); // not the guest, the pairing, the one that is off or the one in use
    now += DAY; await minutes(3);
    expect(ran).toHaveLength(8);
    await put({ on: true, from: 660, to: 900, every: 7 });
    now += DAY; await minutes(3);
    expect(ran).toHaveLength(8);
    now += 6 * DAY; await minutes(3);
    expect(ran).toHaveLength(12);
  });
  it("prioritises repeated drops, rechecking only eligible rooms in the approved window", async () => {
    const plan = {on:true,from:660,to:900,every:30};
    await put(plan);
    now += DAY;
    for (const d of devices.slice(0,5)) Object.assign(d,{days:[{cuts:0},{cuts:1},{cuts:2}]});
    const get = async () => (await app.inject({url:"/api/ops/cast-tests",headers:it_})).json();
    expect(await get()).toMatchObject({waiting:0,warnings:[{room:"CT5",reason:"Repeated casting drops"}]});
    await put({...plan,proactive:true});
    Object.assign(devices[4], {checkoutPending:true});
    expect(await get()).toMatchObject({waiting:0,warnings:[]});
    Object.assign(devices[4], {checkoutPending:false});
    expect((await get()).waiting).toBe(1);
    ran = [];
    await minutes(3);
    expect(ran).toEqual(["d5"]);
    expect((await get()).warnings).toEqual([]);
    await put(plan);
  });
  it("stops for the day when every room fails the same way", async () => {
    await put({ on: true, from: 660, to: 900, every: 1 });
    devices.push(...["9", "10", "11", "12", "13"].map((n) => ({ id: "d" + n, room: "CT" + n, live: true, casting: false })));
    for (const d of devices.slice(8)) await db.room.create({ data: { roomNumber: d.room, chromecastIp: "", pairingCode: d.id.slice(1).padStart(2, "0") + "77", pairingCodeUntil: new Date() } });
    fails = "open"; ran = []; now += DAY;
    await minutes(6);
    expect(ran.length).toBe(6);
    expect((await app.inject({ url: "/api/ops/cast-tests", headers: desk })).json().held).toBe(true);
    fails = ""; now += DAY; await minutes(6);
    expect(ran.length).toBe(15);
  });
});
