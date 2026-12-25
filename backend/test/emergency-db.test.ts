import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerEmergency } from "../src/emergency.js";
import { hashToken } from "../src/guest-services/token.js";
import { DEVICE_ROUTES } from "../src/shield.js";
import { bearer, buildTestApp } from "./helpers.js";

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL;

describe.skipIf(!url)("emergency messages on PostgreSQL", () => {
  const db = new PrismaClient({ datasourceUrl: url }), tv = "a".repeat(64), tablet = "b".repeat(64);
  let now = Date.parse("2026-12-25T12:00:00Z"), app: any, desk: any, it_: any, viewer: any;
  const texts = [{ language: "English", title: "Leave now", body: "Use the stairs." }, { language: "Français", title: "Sortez", body: "Prenez les escaliers." }];
  const call = (method: string, path: string, payload?: object, headers = desk) => app.inject({ method, url: "/api/ops/emergency" + path, headers, payload });
  const screen = async (query = "", headers: object = {}, remoteAddress = "10.20.0.9") => (await app.inject({ url: "/api/emergency" + query, headers, remoteAddress })).json().active;
  const rooms = async () => Object.fromEntries((await call("GET", "")).json().rooms.filter((r: any) => r.room.startsWith("EM")).map((r: any) => [r.room, r.state]));
  const clean = async () => { await db.siteConfig.deleteMany({ where: { id: "emergency" } }); await db.room.deleteMany({ where: { roomNumber: { startsWith: "EM" } } }); };
  const open = async () => { const built = await buildTestApp((a) => registerEmergency(a, db, () => now)); app = built.app; desk = bearer((await built.tokenFor("FRONT_DESK")).token); it_ = bearer((await built.tokenFor("IT_TECHNICIAN")).token); viewer = bearer((await built.tokenFor("VIEWER")).token); };
  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    await clean();
    for (const n of [1, 2, 3, 4]) await db.room.create({ data: { roomNumber: "EM" + n, chromecastIp: "", pairingCode: "00" + n + "0", pairingCodeUntil: new Date(), ...(n === 1 && { tvs: { create: { label: "TV", tokenHash: hashToken(tv) } } }), ...(n === 2 && { tablet: { create: { tokenHash: hashToken(tablet) } } }), ...(n === 3 && { tvs: { create: { label: "TV", tokenHash: hashToken("c".repeat(64)) } } }) } });
    await open();
  });
  afterAll(async () => { await clean(); await app?.close(); await db.$disconnect(); });

  it("is quiet until staff who look after guests start one", async () => {
    expect(await screen()).toBeNull();
    expect((await call("POST", "", { kind: "emergency", texts, rooms: null }, viewer)).statusCode).toBe(403);
    expect((await call("POST", "", { kind: "emergency", texts: [], rooms: null })).statusCode).toBe(400);
    expect((await call("POST", "", { kind: "emergency", texts, rooms: ["EM1", "EM99"] })).statusCode).toBe(400);
    for (const r of ["GET /api/emergency", "POST /api/emergency/panel"]) expect(DEVICE_ROUTES.has(r)).toBe(true);
  });
  it("reaches every screen and says which rooms it has not reached", async () => {
    const { id } = (await call("POST", "", { kind: "emergency", texts, rooms: null })).json();
    expect(await screen()).toEqual({ id, kind: "emergency", texts });
    expect(await rooms()).toEqual({ EM1: "waiting", EM2: "waiting", EM3: "waiting", EM4: "none" });
    await screen("?shown=" + id, { "x-room-tv": tv });
    await screen("?read=1&shown=" + id, { cookie: "hotelTablet=" + tablet });
    await screen("?room=EM3&shown=" + id); // says it is EM3, can't prove it
    await screen("?shown=old", { "x-room-tv": "c".repeat(64) });
    expect(await rooms()).toEqual({ EM1: "showing", EM2: "read", EM3: "waiting", EM4: "none" });
    expect((await call("GET", "")).json().others).toBe(1);
    now += 40_000;
    expect(await rooms()).toMatchObject({ EM1: "lost", EM2: "read" });
  });
  it("carries on after a restart, and only ends when told to", async () => {
    await app.close(); await open();
    now += 24 * 3_600_000;
    expect((await screen())?.kind).toBe("emergency");
    expect((await call("POST", "/end", { allClear: true })).statusCode).toBe(204);
    expect((await screen())?.kind).toBe("clear");
    now += 6 * 60_000;
    expect(await screen()).toBeNull();
  });
  it("still shows on every screen when the database is down", async () => {
    let down = false;
    const broken = new Proxy(db, { get: (t: any, k) => (down && ["siteConfig", "roomTv", "roomTablet"].includes(k as string) ? new Proxy({}, { get: () => async () => { throw new Error("down"); } }) : t[k]) });
    const built = await buildTestApp((a) => registerEmergency(a, broken as typeof db, () => now));
    const token = (await built.tokenFor("FRONT_DESK")).token, ask = () => built.app.inject({ url: "/api/emergency", headers: { "x-room-tv": tv }, remoteAddress: "10.20.0.9" });
    expect((await ask()).json().active).toBeNull();
    down = true;
    expect((await built.app.inject({ method: "POST", url: "/api/ops/emergency", headers: bearer(token), payload: { kind: "emergency", texts, rooms: null } })).statusCode).toBe(201);
    expect((await ask()).json().active.kind).toBe("emergency");
    await built.app.inject({ method: "POST", url: "/api/ops/emergency/end", headers: bearer(token), payload: { allClear: false } });
    expect((await ask()).json().active).toBeNull();
    await built.app.close();
  });
  it("limits a drill to chosen rooms and half an hour", async () => {
    await call("POST", "", { kind: "drill", texts, rooms: ["EM1"] });
    expect((await screen("", { "x-room-tv": tv }))?.kind).toBe("drill");
    expect(await screen("?room=EM1", { cookie: "hotelTablet=" + tablet })).toBeNull(); // proven to be EM2
    expect(await screen()).toBeNull();
    now += 31 * 60_000;
    expect(await screen("", { "x-room-tv": tv })).toBeNull();
    expect((await call("GET", "")).json().active).toBeNull();
  });
  it("lets the alarm panel start and end its own message, and nothing of the staff's", async () => {
    const panel = (key: string, state: string) => app.inject({ method: "POST", url: "/api/emergency/panel", headers: { authorization: "Bearer " + key }, payload: { state }, remoteAddress: "10.30.0.2" });
    expect((await call("POST", "/panel", { messageId: "leave" })).statusCode).toBe(403);
    const made = await call("POST", "/panel", { messageId: "leave" }, it_);
    const { key } = made.json();
    expect(JSON.stringify((await call("GET", "")).json())).not.toContain(key);
    expect((await panel("x".repeat(43), "alarm")).statusCode).toBe(401);
    expect((await panel(key, "alarm")).statusCode).toBe(204);
    const first = await screen();
    expect(first.texts[0].title).toBe("Leave the building now");
    await panel(key, "alarm");
    expect((await screen()).id).toBe(first.id);
    await panel(key, "normal");
    expect((await screen()).kind).toBe("clear");
    await call("POST", "", { kind: "emergency", texts, rooms: null });
    await panel(key, "normal");
    expect((await screen()).kind).toBe("emergency");
    await call("POST", "/end", { allClear: false });
    expect(await screen()).toBeNull();
    expect((await call("PUT", "/messages", { messages: [{ id: "mine", name: "Mine", texts }] })).statusCode).toBe(409);
    await call("DELETE", "/panel", undefined, it_);
    expect((await panel(key, "alarm")).statusCode).toBe(401);
    expect((await call("PUT", "/messages", { messages: [{ id: "mine", name: "Mine", texts }] })).statusCode).toBe(200);
  });
});
