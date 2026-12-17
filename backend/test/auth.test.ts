import { describe, expect, it } from "vitest";
import { requireAnyPermission, requirePermission } from "../src/auth.js";
import { bearer, buildTestApp } from "./helpers.js";

const setup = () =>
  buildTestApp((app) => {
    app.post("/t", { preHandler: requirePermission("content.manage") }, async (req) => ({ who: req.account?.username }));
  });

describe("requirePermission", () => {
  it("rejects a missing token", async () => {
    const { app } = await setup();
    expect((await app.inject({ method: "POST", url: "/t" })).statusCode).toBe(401);
  });

  it("returns 403 without the permission", async () => {
    const { app, tokenFor } = await setup();
    const { token } = await tokenFor("VIEWER");
    const res = await app.inject({ method: "POST", url: "/t", headers: bearer(token) });
    expect(res.statusCode).toBe(403);
    expect(res.json().message).toBe("Your role doesn't include this");
  });

  it("passes with the permission and exposes the account", async () => {
    const { app, tokenFor } = await setup();
    const { token, user } = await tokenFor("CONTENT_EDITOR");
    const res = await app.inject({ method: "POST", url: "/t", headers: bearer(token) });
    expect(res.statusCode).toBe(200);
    expect(res.json().who).toBe(user.username);
  });

  it("rejects a disabled user's token", async () => {
    const { app, store, tokenFor } = await setup();
    const { token, user } = await tokenFor("ADMINISTRATOR");
    expect((await app.inject({ method: "POST", url: "/t", headers: bearer(token) })).statusCode).toBe(200);
    await store.update(user.id, { active: false });
    expect((await app.inject({ method: "POST", url: "/t", headers: bearer(token) })).statusCode).toBe(401);
  });

  it("uses the role stored now, not the one in the token", async () => {
    const { app, store, tokenFor } = await setup();
    const { token, user } = await tokenFor("CONTENT_EDITOR");
    await store.update(user.id, { role: "VIEWER" });
    expect((await app.inject({ method: "POST", url: "/t", headers: bearer(token) })).statusCode).toBe(403);
  });

  it("rejects a token for a user that no longer exists", async () => {
    const { app } = await setup();
    const token = app.jwt.sign({ sub: "gone", username: "gone", role: "ADMINISTRATOR" });
    expect((await app.inject({ method: "POST", url: "/t", headers: bearer(token) })).statusCode).toBe(401);
  });

  it("rejects expired, unsigned, altered and foreign tokens", async () => {
    const { app, tokenFor } = await setup();
    const { token, user } = await tokenFor("ADMINISTRATOR");
    const claims = { sub: user.id, username: user.username, role: user.role };
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const [head, body, signature] = token.split(".");
    const foreign = await buildTestApp(() => {});
    const bad = {
      expired: app.jwt.sign({ ...claims, iat: Math.floor(Date.now() / 1000) - 60, exp: Math.floor(Date.now() / 1000) - 1 } as never),
      unsigned: `${part({ alg: "none", typ: "JWT" })}.${body}.`,
      altered: `${head}.${part({ ...claims, role: "ADMINISTRATOR", extra: 1 })}.${signature}`,
      array: `${head}.${Buffer.from("[]").toString("base64url")}.${signature}`,
      empty: "",
    };
    for (const [name, value] of Object.entries(bad))
      expect((await app.inject({ method: "POST", url: "/t", headers: bearer(value) })).statusCode, name).toBe(401);
    // Same secret, but a user this server does not know.
    const other = (await foreign.tokenFor("ADMINISTRATOR")).token;
    expect((await app.inject({ method: "POST", url: "/t", headers: bearer(other) })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/t", headers: bearer(token) })).statusCode).toBe(200);
  });
});

describe("requireAnyPermission", () => {
  const setupAny = () =>
    buildTestApp((app) => {
      app.get("/any", { preHandler: requireAnyPermission("guests.manage", "network.manage") }, async () => ({ ok: true }));
    });

  it("rejects a missing token", async () => {
    const { app } = await setupAny();
    expect((await app.inject({ url: "/any" })).statusCode).toBe(401);
  });

  it("passes with either permission", async () => {
    const { app, tokenFor } = await setupAny();
    for (const role of ["FRONT_DESK", "IT_TECHNICIAN"] as const) {
      const { token } = await tokenFor(role);
      expect((await app.inject({ url: "/any", headers: bearer(token) })).statusCode).toBe(200);
    }
  });

  it("returns 403 with neither", async () => {
    const { app, tokenFor } = await setupAny();
    const { token } = await tokenFor("CONTENT_EDITOR");
    const res = await app.inject({ url: "/any", headers: bearer(token) });
    expect(res.statusCode).toBe(403);
    expect(res.json().message).toBe("Your role doesn't include this");
  });
});
