import { describe, expect, it, vi } from "vitest";
import { registerAudit } from "../src/audit.js";
import { base32, mfaKey, seal, stepAt, totp, unseal, verifyTotp } from "../src/mfa.js";
import { hashPassword } from "../src/passwords.js";
import { credentialVersion } from "../src/auth.js";
import { registerUserRoutes } from "../src/user-routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const RFC_SECRET = Buffer.from("12345678901234567890");

describe("authenticator codes", () => {
  it("matches the RFC 6238 SHA-1 test vectors", () => {
    expect(base32(RFC_SECRET)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(totp(RFC_SECRET, stepAt(59_000), 8)).toBe("94287082");
    expect(totp(RFC_SECRET, stepAt(1_111_111_109_000), 8)).toBe("07081804");
    expect(totp(RFC_SECRET, stepAt(1_234_567_890_000), 8)).toBe("89005924");
  });

  it("allows one step of drift and never the same step twice", () => {
    const now = 1_700_000_000_000;
    const step = stepAt(now);
    expect(verifyTotp(RFC_SECRET, totp(RFC_SECRET, step - 1), now, null)).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, totp(RFC_SECRET, step + 1), now, null)).toBe(step + 1);
    expect(verifyTotp(RFC_SECRET, totp(RFC_SECRET, step - 2), now, null)).toBeNull();
    expect(verifyTotp(RFC_SECRET, totp(RFC_SECRET, step), now, step)).toBeNull();
    expect(verifyTotp(RFC_SECRET, "12345", now, null)).toBeNull();
  });

  it("seals secrets to one account", () => {
    const key = mfaKey("k".repeat(32));
    const sealed = seal(key, "user-a", RFC_SECRET);
    expect(unseal(key, "user-a", sealed)).toEqual(RFC_SECRET);
    expect(() => unseal(key, "user-b", sealed)).toThrow();
    expect(() => mfaKey("short")).toThrow();
  });
});

const PASSWORD = "hub-admin-password";
const payloadOf = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());

async function hub() {
  const ctx = await buildTestApp((app) => {
    registerAudit(app);
    registerUserRoutes(app, { fleet: true, mfaKey: mfaKey("test-mfa-key-of-at-least-32-chars!") });
  });
  const admin = await ctx.store.create({ username: "boss", displayName: "Boss", passwordHash: await hashPassword(PASSWORD), role: "ADMINISTRATOR" });
  await ctx.store.create({ username: "ops", displayName: "Ops", passwordHash: await hashPassword(PASSWORD), role: "ADMINISTRATOR" });
  const login = (username: string) =>
    ctx.app.inject({ method: "POST", url: "/api/auth/login", payload: { username, password: PASSWORD } });
  const code = (ticket: string, value: string) =>
    ctx.app.inject({ method: "POST", url: "/api/auth/mfa", payload: { ticket, code: value } });
  const me = (token: string) => ctx.app.inject({ method: "GET", url: "/api/auth/me", headers: bearer(token) });
  // Sets up the account's authenticator and returns its secret and a session.
  const enroll = async (username: string) => {
    const { ticket } = (await login(username)).json();
    const secret = Buffer.from(payloadOf(ticket).setup, "base64url");
    const used = totp(secret, stepAt(Date.now()));
    const res = await code(ticket, used);
    return { secret, used, ...res.json() } as { secret: Buffer; used: string; token: string; recoveryCodes: string[] };
  };
  return { ...ctx, admin, login, code, me, enroll };
}

describe("hub sign-in with authenticator", () => {
  it("asks for setup first and gives no session for the password alone", async () => {
    const { login, me } = await hub();
    const res = await login("boss");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ mfa: "setup" });
    expect(body.token).toBeUndefined();
    expect(body.setup.uri).toMatch(/^otpauth:\/\/totp\/Hotel%20fleet%3Aboss\?secret=[A-Z2-7]+&issuer=Hotel%20fleet/);
    expect((await me(body.ticket)).statusCode).toBe(401);
  });

  it("finishes setup with a code and returns ten recovery codes once", async () => {
    const { enroll, me, store, admin } = await hub();
    const { secret, token, recoveryCodes } = await enroll("boss");
    expect(recoveryCodes).toHaveLength(10);
    expect((await me(token)).json()).toMatchObject({ username: "boss", mfaEnabled: true });
    const saved = (await store.findById(admin.id))!;
    expect(saved.mfaSecret).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(saved.mfaSecret).not.toContain(secret.toString("base64url"));
    expect(saved.mfaRecovery).toHaveLength(10);
    expect(saved.mfaRecovery).not.toContain(recoveryCodes[0]);
  });

  it("rejects a reused code and accepts each recovery code once", async () => {
    const { enroll, login, code } = await hub();
    const { secret, used, recoveryCodes } = await enroll("boss");
    // The used code is still inside the drift allowance in the next 30 seconds, and must stay refused.
    const next = (stepAt(Date.now()) + 1) * 30_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(next);
    let ticket = (await login("boss")).json().ticket;
    expect((await login("boss")).json().mfa).toBe("code");
    expect((await code(ticket, used)).statusCode).toBe(401);
    expect((await code(ticket, totp(secret, stepAt(next)))).statusCode).toBe(200);
    clock.mockRestore();
    ticket = (await login("boss")).json().ticket;
    expect((await code(ticket, recoveryCodes[3].toLowerCase())).statusCode).toBe(200);
    expect((await code(ticket, recoveryCodes[3])).statusCode).toBe(401);
  });

  it("locks after five wrong codes even when the password is entered again", async () => {
    const { enroll, login, code } = await hub();
    await enroll("boss");
    for (let i = 0; i < 5; i++) {
      const { ticket } = (await login("boss")).json();
      expect((await code(ticket, "000000")).statusCode).toBe(401);
    }
    expect((await login("boss")).statusCode).toBe(423);
  });

  it("refuses sessions that skipped the code", async () => {
    const { app, admin, me } = await hub();
    const legacy = app.jwt.sign({ sub: admin.id, username: admin.username, role: admin.role, version: credentialVersion(admin) });
    expect((await me(legacy)).statusCode).toBe(401);
  });

  it("lets another administrator reset it, which ends that account's sessions", async () => {
    const { app, enroll, me, login, admin } = await hub();
    const boss = await enroll("boss");
    const ops = await enroll("ops");
    const reset = (token: string) =>
      app.inject({ method: "POST", url: `/api/users/${admin.id}/mfa/reset`, headers: bearer(token) });
    expect((await reset(boss.token)).statusCode).toBe(403);
    expect((await reset(ops.token)).statusCode).toBe(403); // A fleet administrator needs independent review.
    expect((await me(boss.token)).statusCode).toBe(200);
    await app.users.update(admin.id, { role: "VIEWER" });
    expect((await reset(ops.token)).statusCode).toBe(204);
    expect((await me(boss.token)).statusCode).toBe(401);
    expect((await login("boss")).json().mfa).toBe("setup");
    expect((await me(ops.token)).statusCode).toBe(200);
  });

  it("is off on hotel consoles", async () => {
    const { app } = await buildTestApp((a) => registerUserRoutes(a));
    expect((await app.inject({ method: "POST", url: "/api/auth/mfa", payload: {} })).statusCode).toBe(404);
  });
});
