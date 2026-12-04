import { describe, expect, it } from "vitest";
import { registerAudit } from "../src/audit.js";
import { hashPassword } from "../src/passwords.js";
import { registerUserRoutes } from "../src/user-routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const PASSWORD = "front-desk-pass";

async function setup() {
  const ctx = await buildTestApp((app) => {
    registerAudit(app);
    registerUserRoutes(app);
  });
  const fd = await ctx.store.create({
    username: "frontdesk",
    displayName: "Front Desk",
    passwordHash: await hashPassword(PASSWORD),
    role: "FRONT_DESK",
  });
  const login = (username: string, password: string) =>
    ctx.app.inject({ method: "POST", url: "/api/auth/login", payload: { username, password } });
  return { ...ctx, fd, login };
}

describe("sign-in", () => {
  it("returns a token and the public user, never the hash", async () => {
    const { login } = await setup();
    const res = await login(" FrontDesk ", PASSWORD);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.token).toBeTruthy();
    expect(body.user).toMatchObject({ username: "frontdesk", role: "FRONT_DESK", roleLabel: "Front desk" });
    expect(body.user.permissions).toContain("guests.manage");
    expect(res.body).not.toContain("passwordHash");
    expect(res.body).not.toContain("scrypt");
  });

  it("gives the same answer for an unknown user and a wrong password", async () => {
    const { login } = await setup();
    const a = await login("nobody", PASSWORD);
    const b = await login("frontdesk", "wrong-password");
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json().message).toBe("Invalid credentials");
    expect(b.json().message).toBe("Invalid credentials");
  });

  it("locks after five failures", async () => {
    const { login, store, fd } = await setup();
    for (let i = 0; i < 5; i++) expect((await login("frontdesk", "wrong-password")).statusCode).toBe(401);
    const locked = await login("frontdesk", PASSWORD);
    expect(locked.statusCode).toBe(423);
    expect(locked.json().message).toBe("Too many failed sign-ins. Try again in 15 minutes.");
    await store.update(fd.id, { lockedUntil: new Date(Date.now() - 1) });
    expect((await login("frontdesk", PASSWORD)).statusCode).toBe(200);
    expect((await store.findById(fd.id))?.failedLogins).toBe(0);
  });

  it("refuses a disabled account", async () => {
    const { login, store, fd } = await setup();
    await store.update(fd.id, { active: false });
    const res = await login("frontdesk", PASSWORD);
    expect(res.statusCode).toBe(403);
    expect(res.json().message).toBe("This account is disabled.");
  });

  it("records the sign-in time", async () => {
    const { login, store, fd } = await setup();
    await login("frontdesk", PASSWORD);
    expect((await store.findById(fd.id))?.lastLoginAt).toBeInstanceOf(Date);
  });
});

describe("own account", () => {
  it("returns me", async () => {
    const { app, login } = await setup();
    const { token } = (await login("frontdesk", PASSWORD)).json();
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: bearer(token) });
    expect(me.json()).toMatchObject({ username: "frontdesk", displayName: "Front Desk" });
  });

  it("changes the password", async () => {
    const { app, login } = await setup();
    const { token } = (await login("frontdesk", PASSWORD)).json();
    const change = (currentPassword: string, newPassword: string) =>
      app.inject({ method: "POST", url: "/api/auth/password", headers: bearer(token), payload: { currentPassword, newPassword } });
    const wrong = await change("not-my-password", "a-new-password");
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().message).toBe("Current password is wrong.");
    const short = await change(PASSWORD, "short");
    expect(short.statusCode).toBe(400);
    expect(short.json().message).toBe("Password must be at least 10 characters.");
    expect((await change(PASSWORD, "a-new-password")).statusCode).toBe(204);
    expect((await login("frontdesk", PASSWORD)).statusCode).toBe(401);
    expect((await login("frontdesk", "a-new-password")).statusCode).toBe(200);
  });
});

describe("user management", () => {
  it("is limited to users.manage", async () => {
    const { app, tokenFor } = await setup();
    const { token } = await tokenFor("IT_TECHNICIAN");
    expect((await app.inject({ method: "GET", url: "/api/users", headers: bearer(token) })).statusCode).toBe(403);
  });

  it("creates, lists, edits, resets and unlocks", async () => {
    const { app, store, tokenFor, login, fd } = await setup();
    const { token } = await tokenFor("ADMINISTRATOR");
    const h = bearer(token);

    const created = await app.inject({
      method: "POST",
      url: "/api/users",
      headers: h,
      payload: { username: "Editor", displayName: "Content Editor", role: "CONTENT_EDITOR", password: "editor-pass-1" },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ username: "editor", role: "CONTENT_EDITOR" });
    expect(created.body).not.toContain("scrypt");

    const dup = await app.inject({
      method: "POST",
      url: "/api/users",
      headers: h,
      payload: { username: "editor", displayName: "Again", role: "VIEWER", password: "editor-pass-2" },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().message).toBe("That username is taken.");

    const short = await app.inject({
      method: "POST",
      url: "/api/users",
      headers: h,
      payload: { username: "viewer2", displayName: "V", role: "VIEWER", password: "short" },
    });
    expect(short.statusCode).toBe(400);

    const list = (await app.inject({ method: "GET", url: "/api/users", headers: h })).json();
    expect(list.map((u: { username: string }) => u.username)).toEqual([...list.map((u: { username: string }) => u.username)].sort());

    const patched = await app.inject({ method: "PATCH", url: `/api/users/${fd.id}`, headers: h, payload: { role: "VIEWER", displayName: "Desk" } });
    expect(patched.json()).toMatchObject({ role: "VIEWER", displayName: "Desk" });

    for (let i = 0; i < 5; i++) await login("frontdesk", "wrong-password");
    expect((await login("frontdesk", PASSWORD)).statusCode).toBe(423);
    expect((await app.inject({ method: "POST", url: `/api/users/${fd.id}/unlock`, headers: h })).statusCode).toBe(204);
    expect((await login("frontdesk", PASSWORD)).statusCode).toBe(200);

    const reset = await app.inject({ method: "POST", url: `/api/users/${fd.id}/password`, headers: h, payload: { password: "reset-pass-123" } });
    expect(reset.statusCode).toBe(204);
    expect((await login("frontdesk", "reset-pass-123")).statusCode).toBe(200);
    expect((await store.findById(fd.id))?.failedLogins).toBe(0);

    expect((await app.inject({ method: "PATCH", url: "/api/users/nope", headers: h, payload: { role: "VIEWER" } })).statusCode).toBe(404);
  });

  it("protects the last administrator", async () => {
    const { app, tokenFor } = await setup();
    const { token, user } = await tokenFor("ADMINISTRATOR");
    const h = bearer(token);
    for (const payload of [{ role: "VIEWER" }, { active: false }]) {
      const res = await app.inject({ method: "PATCH", url: `/api/users/${user.id}`, headers: h, payload });
      expect(res.statusCode).toBe(409);
      expect(res.json().message).toBe("At least one active Administrator is required.");
    }
    await tokenFor("ADMINISTRATOR");
    expect((await app.inject({ method: "PATCH", url: `/api/users/${user.id}`, headers: h, payload: { role: "VIEWER" } })).statusCode).toBe(200);
  });
});

describe("audit", () => {
  it("records changes and sign-ins, readable by administrators", async () => {
    const { app, tokenFor, login, fd } = await setup();
    const { token, user } = await tokenFor("ADMINISTRATOR");
    await app.inject({ method: "PATCH", url: `/api/users/${fd.id}`, headers: bearer(token), payload: { displayName: "Desk" } });
    await login("frontdesk", "wrong-password");
    const rows = (await app.inject({ method: "GET", url: "/api/audit?limit=10", headers: bearer(token) })).json();
    expect(rows[0]).toMatchObject({ username: "frontdesk", route: "/api/auth/login", status: 401 });
    expect(rows[1]).toMatchObject({ username: user.username, method: "PATCH", route: "/api/users/:id", status: 200 });
    expect(rows.some((r: { method: string }) => r.method === "GET")).toBe(false);
  });
});
