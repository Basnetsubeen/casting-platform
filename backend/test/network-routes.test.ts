import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import sensible from "@fastify/sensible";
import jwt from "@fastify/jwt";
import { registerNetworkRoutes } from "../src/network-routes.js";
import { closeNetworkConfigAgents } from "../src/network-config-client.js";

let dir: string;
let socketPath: string;
let server: Server | undefined;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ncs-routes-"));
  socketPath = path.join(dir, "network-config.sock");
});

afterEach(async () => {
  await closeNetworkConfigAgents();
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

function buildTestApp() {
  const app = Fastify();
  app.register(sensible);
  app.register(jwt, { secret: "test-secret" });
  registerNetworkRoutes(app, socketPath);
  return app;
}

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

  it("returns 502 when network-config-service isn't listening on the socket", async () => {
    const app = buildTestApp();
    await app.ready();
    const token = app.jwt.sign({ sub: "admin", role: "admin" });
    // socketPath's parent dir exists (mkdtemp) but nothing is listening on it.

    const res = await app.inject({
      method: "GET",
      url: "/api/network/ports",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(502);
  });

  it("allows a valid admin token through to a real network-config-service on the socket", async () => {
    server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ports: [] }));
    });
    await new Promise<void>((resolve) => server!.listen(socketPath, resolve));

    const app = buildTestApp();
    await app.ready();
    const token = app.jwt.sign({ sub: "admin", role: "admin" });

    const res = await app.inject({
      method: "GET",
      url: "/api/network/ports",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ports: [] });
  });
});
