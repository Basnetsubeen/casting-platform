import { afterEach, expect, it, vi } from "vitest";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { buildTestApp, bearer } from "./helpers.js";
import { registerControllerRecovery } from "../src/controller-recovery.js";
import { registerUserRoutes } from "../src/user-routes.js";
import { registerFleet } from "../src/fleet/routes.js";
import { hashPassword } from "../src/passwords.js";
import { PrismaUserStore } from "../src/users.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const url = process.env.FLEET_SCOPE_TEST_URL;
const path = "/api/auth/recovery/";

it("disables controller recovery without a valid trust anchor", async () => {
  vi.stubEnv("FLEET_RECOVERY_PUBLIC_KEY", "invalid");
  const { app } = await buildTestApp((a) => registerControllerRecovery(a, {} as PrismaClient));
  for (const action of ["request", "complete"]) {
    expect(
      (await app.inject({ method: "POST", url: path + action, payload: { username: "admin" } })).statusCode,
    ).toBe(409);
  }
  await app.close();
});

it.skipIf(!url)(
  "binds approval to one enrolled hotel and active admin, audits redemption and invalidates sessions",
  async () => {
    expect(new URL(url!).hostname).toBe("127.0.0.1");
    expect(new URL(url!).pathname).toBe("/fleet_scope_test");
    const db = new PrismaClient({ datasourceUrl: url });
    const site = randomUUID(),
      other = randomUUID(),
      username = randomUUID();
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    vi.stubEnv("FLEET_HOTEL_ID", site)
      .stubEnv(
        "FLEET_RECOVERY_PRIVATE_KEY",
        privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
      )
      .stubEnv("FLEET_RECOVERY_PUBLIC_KEY", publicKey.export({ format: "der", type: "spki" }).toString("base64"));
    const {
      app: hub,
      store,
      tokenFor,
    } = await buildTestApp((a) => {
      registerUserRoutes(a, { fleet: true });
      registerFleet(a, db);
    });
    const { app } = await buildTestApp((a) => {
      a.users = new PrismaUserStore(db);
      registerUserRoutes(a);
      registerControllerRecovery(a, db);
    });
    const admin = await tokenFor("ADMINISTRATOR");
    const currentPassword = randomUUID(),
      old = randomUUID(),
      newPassword = randomUUID();
    const actor = await store.create({
      username: "operator",
      displayName: "Fleet",
      role: "ADMINISTRATOR",
      passwordHash: await hashPassword(currentPassword),
    });
    vi.stubEnv("FLEET_RECOVERY_ADMIN_ID", actor.id);
    const token = (
      await hub.inject({
        url: "/api/auth/login",
        method: "POST",
        payload: { username: actor.username, password: currentPassword },
      })
    ).json().token;
    const login = (password: string) =>
      app.inject({ method: "POST", url: "/api/auth/login", payload: { username, password } });
    const request = (name = username) =>
      app.inject({ method: "POST", url: path + "request", payload: { username: name } });
    const complete = (payload: object) => app.inject({ method: "POST", url: path + "complete", payload });
    const base = "/api/fleet/hotels/";
    try {
      for (const id of [site, other]) {
        expect(
          (
            await hub.inject({
              method: "POST",
              url: "/api/fleet/hotels",
              headers: bearer(admin.token),
              payload: { id, name: "QA", region: "APAC" },
            })
          ).statusCode,
        ).toBe(201);
      }
      const user = await app.users.create({
        username,
        displayName: "Local",
        role: "ADMINISTRATOR",
        passwordHash: await hashPassword(old),
      });
      const oldToken = (await login(old)).json().token;
      await app.users.update(user.id, { failedLogins: 5, lockedUntil: new Date(Date.now() + 900000) });
      const { challenge } = (await request()).json();
      expect((await request(randomUUID())).json().challenge.length).toBe(challenge.length);
      const body = { username, challenge, ticket: "INC-165", currentPassword };
      const approve = (id = site, data = body, auth = token) =>
        hub.inject({
          method: "POST",
          url: base + id + "/recovery",
          headers: bearer(auth),
          payload: data,
        });
      expect((await approve(site, body, admin.token)).statusCode).toBe(403);
      expect(
        (
          await hub.inject({
            method: "POST",
            url: "/api/users/" + actor.id + "/password",
            headers: bearer(admin.token),
            payload: { password: newPassword },
          })
        ).statusCode,
      ).toBe(403);
      expect((await approve(site, { ...body, currentPassword: "wrong" })).statusCode).toBe(400);
      const wrongHotel = (await approve(other)).json().approval;
      expect((await complete({ username, challenge, approval: wrongHotel, newPassword })).statusCode).toBe(403);
      const signed = await approve();
      expect(signed.statusCode).toBe(200);
      const { approval, expires } = signed.json();
      const data = { username, challenge, approval, newPassword };
      expect((await complete({ ...data, username: "nobody" })).statusCode).toBe(403);
      expect((await complete({ ...data, newPassword: "short" })).statusCode).toBe(400);
      await app.users.update(user.id, { role: "VIEWER" });
      expect((await complete(data)).statusCode).toBe(403);
      await app.users.update(user.id, { role: "ADMINISTRATOR", active: false });
      expect((await complete(data)).statusCode).toBe(403);
      await app.users.update(user.id, { active: true });
      const clock = vi.spyOn(Date, "now").mockReturnValue(expires + 1);
      expect((await complete(data)).statusCode).toBe(403);
      clock.mockRestore();
      const results = await Promise.all([complete(data), complete(data)]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([204, 403]);
      expect((await complete(data)).statusCode).toBe(403);
      expect((await app.inject({ url: "/api/auth/me", headers: bearer(oldToken) })).statusCode).toBe(401);
      expect((await login(old)).statusCode).toBe(401);
      expect((await login(newPassword)).statusCode).toBe(200);
      const logs = await db.auditEvent.findMany({ where: { target: { contains: username } } });
      const approvals = logs.filter((l) => l.method === "APPROVE");
      const reset = logs.filter((l) => l.status === 204);
      expect(reset).toHaveLength(1);
      expect(approvals.map((l) => JSON.parse(l.target!).ref)).toContain(JSON.parse(reset[0].target!).ref);
      for (const value of [approval, challenge, old, newPassword, currentPassword])
        expect(JSON.stringify(logs)).not.toContain(value);
      await db.fleetHotel.update({ where: { id: site }, data: { keyHash: null } });
      expect((await approve()).statusCode).toBe(409);
      expect((await approve()).statusCode).toBe(409);
      expect((await approve()).statusCode).toBe(429);
    } finally {
      await db.user.deleteMany({ where: { username } });
      await db.fleetHotel.deleteMany({ where: { id: { in: [site, other] } } });
      await db.auditEvent.deleteMany({ where: { OR: [{ target: { contains: username } }, { username }] } });
      await app.close();
      await hub.close();
      await db.$disconnect();
    }
  },
  15000,
);
