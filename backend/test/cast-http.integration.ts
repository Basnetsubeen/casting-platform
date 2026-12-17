// Explicit opt-in. Requires the sibling casting-proxy dependencies and a migrated, disposable DB.
import { createProxy } from "../../casting-proxy/src/app.js";
import { buildTestApp } from "./helpers.js";
import { registerCastPairing } from "../src/cast-pairing.js";
import { PrismaClient } from "@prisma/client";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

test("two-room discovery survives a proxy restart and rejects a departed guest", async () => {
  const datasourceUrl = process.env.FLEET_SCOPE_TEST_URL;
  assert.ok(datasourceUrl);
  const url = new URL(datasourceUrl);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/fleet_scope_test");
  assert.equal(url.search, "");
  const db = new PrismaClient({ datasourceUrl });
  const config = {
    sessionTtlMinutes: 15, castingProxyUrl: "", proxySharedSecret: randomUUID(),
    rotateCodeByRoomNumber: async () => { throw Error("unexpected rotation"); },
  };
  const { app } = await buildTestApp(a => registerCastPairing(a, db, config));
  const host = "127.0.0.1";
  const backendUrl = await app.listen({ host, port: 0 });
  const proxy = () => createProxy({ backendUrl, sharedSecret: config.proxySharedSecret }).app;
  let service = proxy();
  const rooms = [0, 1].map(i => ({
    roomNumber: "test-" + randomUUID(), chromecastIp: "192.0.2." + (i + 1),
    pairingCode: "4567", pairingCodeUntil: new Date(Date.now() + 120000), guestDisplayName: "Test",
  }));
  try {
    config.castingProxyUrl = await service.listen({ host, port: 0 });
    const port = Number(new URL(config.castingProxyUrl).port);
    await db.room.createMany({ data: rooms });
    const guests = await Promise.all(rooms.map(async ({ roomNumber, pairingCode }, i) => {
      const response = await fetch(backendUrl + "/api/pair", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ roomNumber, pairingCode, guestDeviceId: "device-" + i }),
      });
      assert.equal(response.status, 201);
      return response.json() as Promise<{ guestSessionId: string; proxyToken: string }>;
    }));
    const lookup = (i: number, device = i) => fetch(
      config.castingProxyUrl + "/api/proxy/discovery/" + guests[i].guestSessionId,
      { headers: { connection: "close", authorization: "Bearer " + guests[i].proxyToken, "x-guest-device-id": "device-" + device } },
    );
    async function verify(i: number) {
      const response = await lookup(i);
      assert.equal(response.status, 200);
      const { roomNumber, chromecastIp } = rooms[i];
      assert.deepEqual(await response.json(), { roomNumber, chromecastIp });
    }
    await verify(0);
    await verify(1);
    assert.equal((await lookup(0, 1)).status, 401);
    await service.close();
    service = proxy();
    await service.listen({ host, port });
    await verify(0);
    await verify(1);
    await db.room.update({ where: { roomNumber: rooms[0].roomNumber }, data: { guestDisplayName: null } });
    assert.equal((await lookup(0)).status, 401);
    await verify(1);
  } finally {
    await service.close();
    await app.close();
    await db.room.deleteMany({ where: { roomNumber: { in: rooms.map(r => r.roomNumber) } } });
    await db.$disconnect();
  }
});
