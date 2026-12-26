import { Experience } from "../src/alerts/experience.js";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { registerCastPairing } from "../src/cast-pairing.js";
import { buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("binds duplicate codes to their room and cancels failed or superseded proxy registrations", async () => {
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_scope_test");
  const db = new PrismaClient({ datasourceUrl: url });
  const prefix = randomUUID();
  const secondPhone = randomUUID();
  const site = "https://www.example-hotel.com";
  const a = prefix + "A", b = prefix + "B";
  const proxy = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", proxy);
  vi.stubEnv("NETWORK_CONFIG_SOCKET_PATH", "");
  vi.stubEnv("REQUIRE_GUEST_POLICY", "0");
  const { app } = await buildTestApp(server => registerCastPairing(server, db, {
    castingProxyUrl: "http://127.0.0.1:1", proxySharedSecret: "test", sessionTtlMinutes: 10,
    rotateCodeByRoomNumber: async () => { throw Error("unexpected code rotation"); },
  }));
  app.experience = new Experience();
  const post = (roomNumber?: string, pairingCode = "1234", guestDeviceId = prefix) => app.inject({ url: "/api/pair", method: "POST",
    payload: { roomNumber, pairingCode, guestDeviceId, discoveryReceipt:guestDeviceId === prefix ? true : undefined } });
  try {
    await db.hotelLandingPage.deleteMany();
    await db.hotelLandingPage.create({ data: { hotelName: "Test", subtitle: "", welcomeTitle: "", websiteUrl: site } });
    await db.room.createMany({ data: [a, b].map((roomNumber, n) => ({
      roomNumber, chromecastIp: "192.0.2." + (1 + n), pairingCode: "1234", pairingCodeUntil: new Date(Date.now() + 60000),
    })) });
    const path = "/api/rooms/" + a + "/pairing-code";
    expect((await app.inject({ url: path, remoteAddress: "10.10.20.42" })).statusCode).toBe(403);
    expect((await app.inject({ url: path })).headers["cache-control"]).toBe("no-store");
    expect((await post()).statusCode).toBe(400);
    expect((await post(a, "4567")).statusCode).toBe(401);
    expect(proxy).not.toHaveBeenCalled();
    const paired = await post(b);
    expect(paired.statusCode).toBe(201);
    expect(paired.json()).toMatchObject({ roomNumber: b, chromecastIp: "192.0.2.2", websiteUrl: site });
    expect(app.jwt.verify(paired.json().proxyToken)).toMatchObject({ roomNumber: b, scope: "cast:proxy", stay: expect.any(String) });
    const session = "/api/sessions/" + paired.json().guestSessionId;
    const resolve = (device = prefix) => app.inject({ url: session + "/authorize-proxy?guestDeviceId=" + device,
      headers: { authorization: "Bearer " + paired.json().proxyToken } });
    expect((await app.inject({ url: session })).statusCode).toBe(401);
    expect((await resolve("not-this-phone")).statusCode).toBe(403);
    expect((await resolve()).json()).toMatchObject({ authorized: true, roomNumber: b, chromecastIp: "192.0.2.2" });
    const stats=()=>app.experience!.report({services:[],conditions:[],skipped:[],events:[],recovery:"active"}).paths.find(p=>p.id==="cast");
    expect(stats()).toMatchObject({confirmed:0,pending:1});
    const ack = (roomNumber:string) => app.inject({method:"POST",url:session+"/discovered",
      headers:{ authorization:"Bearer "+paired.json().proxyToken, "x-guest-device-id":prefix },
      payload:{ roomNumber, chromecastIp:"192.0.2.2", retried:false }});
    expect((await ack(a)).statusCode).toBe(403);
    expect((await ack(b)).statusCode).toBe(204);
    expect((await ack(b)).statusCode).toBe(204);
    expect(stats()).toMatchObject({confirmed:1,pending:0});
    proxy.mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(new Response(null,{status:503}));
    expect((await post(a)).statusCode).toBe(503);
    proxy.mockRejectedValueOnce(new Error("offline"));
    expect((await post(a)).statusCode).toBe(503);
    proxy.mockImplementationOnce(async () => {
      await db.room.update({ where: { roomNumber: a }, data: { stayId: randomUUID() } });
      return new Response("{}");
    });
    expect((await post(a)).statusCode).toBe(503);
    expect(await db.castSession.count({ where: { guestDeviceId: prefix, status: "ACTIVE" } })).toBe(1);
    expect(await db.castSession.count({ where: { guestDeviceId: prefix, status: "TERMINATED" } })).toBe(3);
    const other = (await post(b, "1234", secondPhone)).json();
    const end = (id: string, device = secondPhone) => app.inject({
      method: "POST", url: "/api/sessions/" + id + "/end",
      headers: { authorization: "Bearer " + other.proxyToken, "x-guest-device-id": device },
    });
    expect((await end(paired.json().guestSessionId)).statusCode).toBe(403);
    expect((await end(other.guestSessionId, "different-device")).statusCode).toBe(403);
    const mine = "/api/sessions/" + other.guestSessionId;
    expect((await app.inject({ method: "POST", url: mine + "/end" })).statusCode).toBe(401);
    const lookup = () => app.inject({ url: mine + "/authorize-proxy",
      headers: { authorization: "Bearer " + other.proxyToken, "x-guest-device-id": secondPhone } });
    expect((await lookup()).statusCode).toBe(200);
    expect(stats()).toMatchObject({confirmed:2,pending:0,retried:1,restored:0});
    expect((await end(other.guestSessionId)).statusCode).toBe(204);
    expect((await end(other.guestSessionId)).statusCode).toBe(204);
    expect((await lookup()).statusCode).toBe(401);
    expect((await db.castSession.findUniqueOrThrow({ where: { guestSessionId: other.guestSessionId } })).endedAt).toBeTruthy();
    await db.room.update({ where: { roomNumber: a }, data: { pairingCodeUntil: new Date(Date.now()+60_000) } });
    proxy.mockImplementationOnce(async () => {
      await db.room.update({ where: { roomNumber: a }, data: { pairingCodeUntil: new Date(0) } });
      return new Response("{}");
    });
    expect((await post(a)).statusCode).toBe(503);
    // Other room changes have no impact. A checkout invalidates both discovery and the old code.
    expect((await resolve()).statusCode).toBe(200);
    await db.room.update({ where: { roomNumber: b }, data: { guestDisplayName: "New stay" } });
    expect((await resolve()).statusCode).toBe(401);
    expect((await ack(b)).statusCode).toBe(401);
    expect((await post(b)).statusCode).toBe(401);
    expect(await db.castSession.count({ where: { guestDeviceId: prefix, status: "ACTIVE" } })).toBe(0);
    await db.room.update({ where: { roomNumber: b }, data: { pairingCode: "5678", pairingCodeUntil: new Date(Date.now()+60000) } });
    app.experience = new Experience();
    proxy.mockRejectedValueOnce(new TypeError("temporary connection failure"));
    expect((await post(b, "5678")).statusCode).toBe(201);
    expect(stats()).toMatchObject({pending:1,retried:1,restored:1,confirmed:0});
    expect(app.experience.fleet([{number:b,active:true}])?.events).toHaveLength(0);
    await db.room.update({ where: { roomNumber: b }, data: { chromecastIp: "192.0.2.3" } });
    expect((await post(b, "5678")).statusCode).toBe(401);
    expect(await db.castSession.count({ where: { guestDeviceId: prefix, status: "ACTIVE" } })).toBe(0);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await db.castSession.deleteMany({ where: { guestDeviceId: { in: [prefix, secondPhone] } } });
    await db.room.deleteMany({ where: { roomNumber: { in: [a, b] } } });
    await app.close();
    await db.$disconnect();
  }
}, 15000);
