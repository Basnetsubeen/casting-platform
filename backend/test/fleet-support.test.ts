import {factorVersion} from "../src/fleet/authority.js";
import {credentialVersion} from "../src/auth.js";
import { randomUUID, randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { it, expect, vi, afterEach } from "vitest";
import { bearer, buildTestApp } from "./helpers.js";
import { registerFleet } from "../src/fleet/routes.js";
import { extend, validate, localPermission, pin, storeGrant } from "../src/fleet/licensing.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
it("clamps calendar months in UTC including leap years", () => {
  expect(extend(new Date("2028-01-31T15:03:04Z"), 1).toISOString()).toBe("2028-02-29T15:03:04.000Z");
  expect(extend(new Date("2028-02-29T15:03:04Z"), 12).toISOString()).toBe("2029-02-28T15:03:04.000Z");
});

const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)(
  "enforces license revisions, remote recovery, scoped engineer tickets and revocation",
  async () => {
    expect(new URL(url!).hostname).toBe("127.0.0.1");
    expect(new URL(url!).pathname).toBe("/fleet_scope_test");
    const key = () => randomBytes(32).toString("base64");
    const token = randomBytes(32).toString("hex");
    vi.stubEnv("FLEET_LICENSE_SECRET", key())
      .stubEnv("FLEET_REQUIRE_LICENSE", "1")
      .stubEnv("FLEET_WG_TOKEN", token)
      .stubEnv("FLEET_WG_PUBLIC_KEY", key())
      .stubEnv("FLEET_WG_ENDPOINT", "relay.example:51820");
    vi.stubEnv("FLEET_LICENSE_PIN", pin());
    const db = new PrismaClient({ datasourceUrl: url });
    const { app, store, tokenFor } = await buildTestApp((a) => registerFleet(a, db));
    const id = randomUUID(),
      hotels = "/api/fleet/hotels",
      path = hotels + "/" + id + "/access";
    const admin = await tokenFor("ADMINISTRATOR"),
      viewer = await tokenFor("VIEWER"),
      tech = await tokenFor("IT_TECHNICIAN");
    const reviewer=await tokenFor("ADMINISTRATOR");
    vi.stubEnv("FLEET_RECOVERY_ADMIN_ID",admin.user.id).stubEnv("FLEET_ADMIN_TOTP","A".repeat(32))
      .stubEnv("FLEET_REVIEWER_ID",reviewer.user.id).stubEnv("FLEET_REVIEWER_TOTP","B".repeat(32));
    for (const op of [admin,reviewer]) op.token=app.jwt.sign({sub:op.user.id,version:credentialVersion(op.user),factor:factorVersion(op.user.id)});
    const headers = bearer(admin.token);
    const post = (payload: object, h = headers) =>
      app.inject({ method: "POST", url: path, headers: h, payload });
    const read = async () => (await app.inject({ url: path, headers })).json();
    const relay = "/api/fleet/support/relay";
    const feed = async () => (await app.inject({ url: relay, headers: bearer(token) })).json();
    try {
      const site = await app.inject({
        method: "POST",
        url: hotels,
        headers,
        payload: { id, name: "Test Hotel", region: "North" },
      });
      expect(site.statusCode).toBe(201);
      expect((await read()).license.term).toBe("pending");
      const resend = (revision: number) => post({ action: "reissue", revision });
      expect((await resend(0)).statusCode).toBe(409);
      const trial = { action: "temporary", revision: 0 };
      expect((await post(trial, bearer(viewer.token))).statusCode).toBe(403);
      expect((await Promise.all([post(trial), post(trial)])).map((r) => r.statusCode).sort()).toEqual([
        200, 409,
      ]);
      expect((await post({ ...trial, revision: 1 })).statusCode).toBe(409);
      const report = async (revision: number) => {
        const r = await app.inject({
          method: "POST",
          url: "/api/fleet/report/" + id,
          headers: { ...bearer(site.json().key), "x-license-revision": String(revision) },
          payload: { version: 1, captured: new Date().toISOString(), devices: [], rooms: [], controls: [] },
        });
        expect(r.statusCode).toBe(204);
        return String(r.headers["x-fleet-license"]);
      };
      const initial = await report(0);
      expect(() => validate(initial, "another-site", pin())).toThrow();
      expect(() => validate("x" + initial, id, pin())).toThrow();
      expect(await localPermission(db, id)).toBe(false);
      vi.stubEnv("FLEET_LICENSE_MIGRATION", "1");
      expect(await localPermission(db, id)).toBe(true);
      expect(await storeGrant(db, id, initial, pin())).toBe(1);
      expect(await localPermission(db, id)).toBe(true);
      await report(1);
      expect((await read()).license.acknowledged).toBe(1);
      const where = { hotelId: id };
      await db.siteLicense.update({ where, data: { expires: new Date(Date.now() - 60000), revision: 2 } });
      expect((await resend(2)).statusCode).toBe(409);
      await storeGrant(db, id, await report(1), pin());
      expect(await localPermission(db, id)).toBe(false);
      const list = await app.inject({
        url: hotels + "/portfolio/licenses?page=1&q=" + id + "&status=expired",
        headers,
      });
      expect(list.json()[0].id).toBe(id);
      await db.fleetTask.create({
        data: {
          id: randomUUID(),
          hotelId: id,
          actorId: admin.user.id,
          actor: "admin",
          kind: "publish",
          payload: {},
          target: id,
          slot: id,
          state: "queued",
          expires: new Date(Date.now() + 50000),
        },
      });
      await app.inject({
        method: "POST",
        url: "/api/fleet/report/" + id + "/next",
        headers: bearer(site.json().key),
        payload: {},
      });
      expect((await db.fleetTask.findFirstOrThrow({ where })).outcome).toMatch(/license expired/);
      expect((await post({ action: "renew", revision: 2 })).statusCode).toBe(200);
      const taskId = randomUUID();
      await db.fleetTask.create({
        data: {
          id: taskId, hotelId: id, actorId: admin.user.id, actor: "admin", kind: "publish",
          payload: {}, target: id, slot: id, state: "queued", expires: new Date(Date.now() + 90000),
        },
      });
      const poll = await app.inject({
        method: "POST",
        url: "/api/fleet/report/" + id + "/next",
        headers: { ...bearer(site.json().key), "x-license-revision": "2" },
        payload: {},
      });
      expect(poll.statusCode).toBe(204);
      expect((await db.fleetTask.findUniqueOrThrow({ where: { id: taskId } })).state).toBe("queued");
      expect(await storeGrant(db, id, String(poll.headers["x-fleet-license"]), pin())).toBe(3);
      expect(await report(3)).toBe(poll.headers["x-fleet-license"]);
      expect(await localPermission(db, id)).toBe(true);
      await expect(storeGrant(db, id, initial, pin())).rejects.toThrow();
      expect((await read()).expired).toBe(false);
      const prior = (await read()).license;
      expect((await resend(3)).statusCode).toBe(200);
      expect((await resend(3)).statusCode).toBe(409);
      expect((await read()).license).toMatchObject({
        expires: prior.expires, term: prior.term, revision: 4, acknowledged: 3,
      });
      const missing = () => app.inject({
        url: hotels + "/portfolio/licenses?page=1&q=" + id + "&status=unconfirmed", headers,
      });
      expect((await missing()).json()[0].id).toBe(id);
      expect(await storeGrant(db, id, await report(3), pin())).toBe(4);
      await report(4);
      expect((await missing()).json()).toEqual([]);
      const restored = await report(0);
      expect((await read()).license.acknowledged).toBe(0);
      expect(await storeGrant(db, id, restored, pin())).toBe(4);
      await report(4);
      expect((await read()).license.acknowledged).toBe(4);
      expect((await app.inject({ url: relay, headers })).statusCode).toBe(401);
      const reason = "TEST-123",
        enroll = { action: "enroll", reason, key: key() };
      expect((await post(enroll)).statusCode).toBe(200);
      const grant = {
        action: "grant",
        username: tech.user.username,
        key: key(),
        minutes: 15,
        port: 443,
        reason,
      };
      expect((await post({ ...grant, username: viewer.user.username })).statusCode).toBe(409);
      expect((await post({ ...grant, port: 22 })).statusCode).toBe(409);
      expect((await post({ ...grant, port: 80 })).statusCode).toBe(400);
      await store.update(tech.user.id, { fleetRegions: ["South"] });
      expect((await post(grant)).statusCode).toBe(409);
      expect((await app.inject({ url: hotels + "/" + id, headers: bearer(tech.token) })).statusCode).toBe(
        404,
      );
      await store.update(tech.user.id, { fleetRegions: ["North"] });
      expect((await post(grant)).statusCode).toBe(200);
      expect((await feed()).grants).toHaveLength(1);
      const myPath = hotels + "/portfolio/my-access";
      const mine = (jwt: string) => app.inject({ url: myPath, headers: bearer(jwt) });
      const end = (jwt: string, serial: number) => app.inject({
        url: myPath, headers: bearer(jwt), method: "POST", payload: { serial },
      });
      expect((await mine(viewer.token)).statusCode).toBe(403);
      expect((await mine(admin.token)).json().grants).toHaveLength(0);
      const response = await mine(tech.token);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body).not.toContain(token);
      expect(response.body).not.toContain(enroll.key);
      const [own] = response.json().grants;
      expect(own).toMatchObject({ id, port: 443, deviceKey: grant.key });
      expect(own.profile).toContain("AllowedIPs = " + own.target + "/32");
      expect((await end(admin.token, own.serial)).statusCode).toBe(404);
      await store.update(tech.user.id, { fleetBrands: ["Not assigned"] });
      expect((await mine(tech.token)).json().grants).toHaveLength(0);
      expect((await feed()).grants).toHaveLength(0);
      await store.update(tech.user.id, { fleetBrands: [] });
      expect((await end(tech.token, own.serial)).statusCode).toBe(200);
      expect((await end(tech.token, own.serial)).statusCode).toBe(404);
      expect((await feed()).grants).toHaveLength(0);
      expect((await post({ ...grant, key: key() })).statusCode).toBe(200);
      await store.update(tech.user.id, { active: false });
      expect((await feed()).grants).toHaveLength(0);
      const oldAddress = own.profile.split("Address = ")[1].split("/")[0];
      await db.supportPeer.updateMany({
        where: { hotelId: id, engineer: tech.user.id },
        data: { expires: new Date(Date.now() - 180000) },
      });
      const ssh={ ...grant, port:22, key:key(),username:admin.user.username };
      expect((await post(ssh)).statusCode).toBe(409);
      expect((await post(ssh,bearer(reviewer.token))).json().reviewed).toBe(true);
      expect((await post({...ssh,minutes:30})).statusCode).toBe(409);
      const future=vi.spyOn(Date,"now").mockReturnValue(Date.now()+301000);
      expect((await post(ssh)).statusCode).toBe(409);
      future.mockRestore();
      expect((await post(ssh,bearer(reviewer.token))).json().reviewed).toBe(true);
      expect((await post(ssh)).statusCode).toBe(200);
      expect((await post(ssh)).statusCode).toBe(409);
      expect((await read()).peers[1].address).toBe(oldAddress);
      expect((await feed()).grants[0].port).toBe(22);
      const peers = (await read()).peers;
      expect((await mine(admin.token)).json().grants[0].port).toBe(22);
      expect(peers[1].profile).toContain(peers[0].address + "/32");
      expect((await post({ action: "revoke", serial: peers[0].serial })).statusCode).toBe(200);
      expect((await feed()).grants).toHaveLength(0);
      expect(await db.auditEvent.count({ where: { target: { startsWith: id } } })).toBe(9);
    } finally {
      await db.auditEvent.deleteMany({ where: { target: { startsWith: id } } });
      await db.supportPeer.deleteMany({ where: { hotelId: id } });
      await db.siteLicense.deleteMany({ where: { hotelId: id } });
      await db.siteConfig.deleteMany({ where: { id: "license:" + id } });
      await db.fleetTask.deleteMany({ where: { hotelId: id } });
      await db.fleetHotel.deleteMany({ where: { id } });
      await app.close();
      await db.$disconnect();
    }
  },
  30000,
);
