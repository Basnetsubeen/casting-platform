import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { registerCastPairing } from "../src/cast-pairing.js";
import { registerMeetingCasting } from "../src/meeting-casting.js";
import { registerMeetings } from "../src/meetings.js";
import { PrismaWifiStore } from "../src/wifi-store.js";
import { bearer, buildTestApp } from "./helpers.js";

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL, MIN = 60_000;
describe.skipIf(!url)("casting in meeting rooms on PostgreSQL", () => {
  let db: PrismaClient, t: Awaited<ReturnType<typeof buildTestApp>>, desk: Record<string, string>, planId: string, room: { id: string }, rooms: ReturnType<typeof registerMeetingCasting>, ended: string[] = [], shift = 0, base = 0, codes = 1000;
  const tag = "C" + Date.now().toString(36).toUpperCase(), name = tag + " Boardroom", clock = () => base + shift * MIN, iso = (min: number) => new Date(base + min * MIN).toISOString();
  const req = (method: string, path: string, payload?: object, headers: Record<string, string> = desk, remoteAddress?: string) => t.app.inject({ method: method as "GET", url: "/api" + path, headers, payload, remoteAddress });
  const event = (o: object = {}) => ({ title: tag + " Board", place: "", startsAt: iso(30), endsAt: iso(90), openMinutes: 0, planId, areaIds: [], devices: 5, onScreens: true, castRooms: [room.id], ...o });
  const code = () => req("GET", `/rooms/${encodeURIComponent(name)}/pairing-code`, undefined, {});
  const pair = (pairingCode: string, guestDeviceId = "phone-1") => req("POST", "/pair", { roomNumber: name, pairingCode, guestDeviceId }, {});
  const allowed = async (s: { guestSessionId: string; guestDeviceId: string; proxyToken: string }) => (await req("GET", `/sessions/${s.guestSessionId}/authorize-proxy`, undefined, { authorization: "Bearer " + s.proxyToken, "x-guest-device-id": s.guestDeviceId })).statusCode;
  const wipe = async () => { await db.meeting.deleteMany({ where: { title: { startsWith: tag } } }); await db.wifiCode.deleteMany({ where: { planId } }); await db.room.deleteMany({ where: { roomNumber: { startsWith: tag } } }); };
  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    db = new PrismaClient({ datasourceUrl: url });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
    t = await buildTestApp((app) => {
      app.decorate("wifi", new PrismaWifiStore(db)); app.decorate("reconciler", { kick: () => {} } as never); app.decorate("castEnded", async (r: string) => { ended.push(r); });
      rooms = registerMeetingCasting(app, db, clock);
      registerMeetings(app, db, async () => [], clock, () => rooms.sync());
      registerCastPairing(app, db, { castingProxyUrl: "http://127.0.0.1:1", proxySharedSecret: "x", sessionTtlMinutes: 600, gate: rooms.gate,
        rotateCodeByRoomNumber: (roomNumber) => db.room.update({ where: { roomNumber }, data: { pairingCode: String(++codes), pairingCodeUntil: new Date(Date.now() + 5 * MIN) } }) });
    });
    desk = bearer((await t.tokenFor("FRONT_DESK")).token);
    planId = (await t.app.wifi.createPlan({ name: tag, downKbps: 10_000, upKbps: 5_000, maxDevices: 3, durationMinutes: 1440 })).id;
  });
  beforeEach(async () => { await wipe(); ended = []; shift = 0; base = Date.now() + 400 * 1440 * MIN;
    room = await db.room.create({ data: { roomNumber: name, chromecastIp: "192.0.2.9", pairingCode: "1111", pairingCodeUntil: new Date(Date.now() + 5 * MIN), meeting: true } }); });
  afterAll(async () => { await wipe(); await db.wifiPlan.deleteMany({ where: { id: planId } }); await t.app.close(); await db.$disconnect(); vi.unstubAllGlobals(); });

  it("nobody can pair between events, even with a code that was right", async () => {
    expect((await code()).statusCode).toBe(409);
    expect((await pair("1111")).json().message).toContain("Nothing is booked");
    await req("POST", "/meetings", event());
    expect((await pair("1111")).statusCode).toBe(409);
    shift = 21;
    expect((await pair("1111")).statusCode).toBe(401); // the code from before the event
    expect((await pair((await code()).json().pairingCode)).statusCode).toBe(201);
  });
  it("every phone is refused the moment the event ends, the TV is cleared, and the next event has its own code", async () => {
    await req("POST", "/meetings", event()); await req("POST", "/meetings", event({ title: tag + " Next", startsAt: iso(90), endsAt: iso(120) }));
    shift = 25;
    const first = (await code()).json().pairingCode, phone = (await pair(first)).json();
    expect(await allowed(phone)).toBe(200);
    rooms.start(); // the server is already running by then, as in index.ts
    shift = 85; await rooms.sync();
    expect(await allowed(phone)).toBe(200); // the next event is near, but this one still has the room
    shift = 90; await rooms.sync();
    expect(await allowed(phone)).toBe(401);
    expect(ended).toEqual([name]);
    expect((await pair(first)).statusCode).toBe(401);
    expect((await code()).json().pairingCode).not.toBe(first);
    shift = 121; await rooms.sync(); await rooms.sync();
    expect(ended).toEqual([name, name]);
    expect((await db.room.findUniqueOrThrow({ where: { id: room.id } })).stayId).not.toContain("event:");
  });
  it("phones follow an event that runs late, and lose it when it is cancelled", async () => {
    const { id } = (await req("POST", "/meetings", event())).json();
    shift = 30;
    const phone = (await pair((await code()).json().pairingCode)).json();
    await req("PUT", "/meetings/" + id, event({ endsAt: iso(150) }));
    expect((await db.castSession.findUniqueOrThrow({ where: { guestSessionId: phone.guestSessionId } })).expiresAt.toISOString()).toBe(iso(150));
    expect((await req("GET", `/meetings/${id}/report`)).json().cast).toBe(1);
    expect((await req("DELETE", "/meetings/" + id)).statusCode).toBe(204);
    expect(await allowed(phone)).toBe(401);
    expect(ended).toEqual([name]);
  });
  it("one room can't be promised to two events at once", async () => {
    const { id } = (await req("POST", "/meetings", event())).json();
    expect((await req("POST", "/meetings", event({ startsAt: iso(60), endsAt: iso(100) }))).json().message).toContain("already casts to " + name);
    expect((await req("POST", "/meetings", event({ startsAt: iso(90), endsAt: iso(100) }))).statusCode).toBe(201);
    expect((await req("PUT", "/meetings/" + id, event())).statusCode).toBe(200);
    expect((await req("POST", "/meetings", event({ castRooms: ["gone"] }))).statusCode).toBe(400);
  });
  it("the screen shows what is on, never the name of a private event, and not to guest Wi-Fi", async () => {
    await req("POST", "/meetings", event({ onScreens: false })); await req("POST", "/meetings", event({ title: tag + " Talk", startsAt: iso(90), endsAt: iso(120) }));
    const screen = (ip?: string) => req("GET", `/rooms/${encodeURIComponent(name)}/meeting`, undefined, {}, ip);
    expect((await screen()).json()).toMatchObject({ on: null, next: [{ title: "Private event" }, { title: tag + " Talk" }] });
    shift = 30;
    expect((await screen()).json()).toMatchObject({ on: { title: "Private event", endsAt: iso(90) }, next: [{ title: tag + " Talk" }] });
    expect((await screen("10.10.20.42")).statusCode).toBe(403);
    expect((await req("GET", "/meeting-rooms")).json().find((r: { id: string }) => r.id === room.id)).toMatchObject({ phones: 0, on: { title: tag + " Board" } });
    expect((await req("GET", "/meeting-rooms", undefined, {})).statusCode).toBe(401);
  });
  it("a bedroom with a guest can't become a meeting room, and a bedroom pairs as before", async () => {
    const bed = tag + " 101";
    await db.room.create({ data: { roomNumber: bed, chromecastIp: "192.0.2.8", pairingCode: "2222", pairingCodeUntil: new Date(Date.now() + 5 * MIN), guestDisplayName: "Ada" } });
    expect((await req("PUT", `/meeting-rooms/${encodeURIComponent(bed)}`, { meeting: true })).statusCode).toBe(409);
    expect((await req("POST", "/pair", { roomNumber: bed, pairingCode: "2222", guestDeviceId: "phone-1" }, {})).statusCode).toBe(201);
    expect((await req("GET", `/rooms/${encodeURIComponent(bed)}/meeting`, undefined, {})).statusCode).toBe(404);
    // Taken out of use during an event: the phones in it lose the screen.
    await req("POST", "/meetings", event()); shift = 30;
    const phone = (await pair((await code()).json().pairingCode)).json();
    expect((await req("PUT", `/meeting-rooms/${encodeURIComponent(name)}`, { meeting: false })).statusCode).toBe(200);
    expect(await allowed(phone)).toBe(401);
  });
});
