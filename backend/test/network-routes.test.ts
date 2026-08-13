import { describe, it, expect, vi, afterEach } from "vitest";
import Fastify from "fastify";
import sensible from "@fastify/sensible";
import jwt from "@fastify/jwt";
import { registerNetworkRoutes } from "../src/network-routes.js";

function buildTestApp() {
  const app = Fastify();
  app.register(sensible);
  app.register(jwt, { secret: "test-secret" });
  registerNetworkRoutes(app, "http://localhost:4200");
  return app;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("network routes auth", () => {
  it("rejects GET /api/network/ports without a token", async () => {
    const app = buildTestApp();
    await app.ready();
    const res = await app.inject({ method: "GET", url: "/api/network/ports" });
    expect(res.statusCode).toBe(401);
  });

  it("rejects PUT /api/network/ports/:portId without a token", async () => {
    const app = buildTestApp();
    await app.ready();
    const res = await app.inject({
      method: "PUT",
      url: "/api/network/ports/port1",
      payload: {},
    });
    expect(res.statusCode).toBe(401);
  });

  it("rejects a token with a non-admin role", async () => {
    const app = buildTestApp();
    await app.ready();
    const token = app.jwt.sign({ sub: "guest", role: "guest" });

    const res = await app.inject({
      method: "GET",
      url: "/api/network/ports",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(403);
  });

  it("allows a valid admin token through and returns 502 when network-config-service is unreachable", async () => {
    const app = buildTestApp();
    await app.ready();
    const token = app.jwt.sign({ sub: "admin", role: "admin" });
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));

    const res = await app.inject({
      method: "GET",
      url: "/api/network/ports",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(502);
  });
});
