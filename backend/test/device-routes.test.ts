import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { registerDeviceRoutes } from "../src/device-routes.js";
import { bearer, buildTestApp } from "./helpers.js";

let server: Server | undefined;
let dir: string | undefined;

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function setup(upstream?: (req: { method?: string; url?: string; actor?: string; body: string }) => [number, unknown]) {
  dir = await mkdtemp(path.join(tmpdir(), "dm-routes-"));
  const socketPath = path.join(dir, "dm.sock");
  if (upstream) {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const [status, payload] = upstream({ method: req.method, url: req.url, actor: req.headers["x-actor"] as string, body });
        res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(payload));
      });
    });
    await new Promise<void>((r) => server!.listen(socketPath, r));
  }
  return buildTestApp((app) => registerDeviceRoutes(app, { socketPath }));
}

describe("device-manager pass-through", () => {
  it("requires a token", async () => {
    const { app } = await setup();
    expect((await app.inject({ method: "GET", url: "/api/dm/devices" })).statusCode).toBe(401);
    await app.close();
  });

  it("lets a viewer read but not act", async () => {
    const { app, tokenFor } = await setup(() => [200, []]);
    const { token } = await tokenFor("VIEWER");
    expect((await app.inject({ method: "GET", url: "/api/dm/devices", headers: bearer(token) })).statusCode).toBe(200);
    const act = await app.inject({ method: "POST", url: "/api/dm/devices/321/actions/adb:reboot", headers: bearer(token), payload: {} });
    expect(act.statusCode).toBe(403);
    await app.close();
  });

  it("lets front desk act but not add or remove devices", async () => {
    const { app, tokenFor } = await setup(() => [201, {}]);
    const { token } = await tokenFor("FRONT_DESK");
    expect((await app.inject({ method: "POST", url: "/api/dm/devices", headers: bearer(token), payload: { ip: "10.0.0.5" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "DELETE", url: "/api/dm/devices/321", headers: bearer(token) })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/dm/devices/321/refresh", headers: bearer(token) })).statusCode).toBe(201);
    await app.close();
  });

  it("forwards path, query, body, status and the acting user", async () => {
    const seen: { method?: string; url?: string; actor?: string; body: string }[] = [];
    const { app, tokenFor } = await setup((req) => {
      seen.push(req);
      return [422, { ok: false, message: "ADB is unauthorized" }];
    });
    const { token, user } = await tokenFor("FRONT_DESK");
    const res = await app.inject({
      method: "POST",
      url: "/api/dm/devices/321/actions/adb:reboot?x=1",
      headers: bearer(token),
      payload: { args: {} },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toBe("ADB is unauthorized");
    expect(seen[0]).toMatchObject({ method: "POST", url: "/devices/321/actions/adb:reboot?x=1", actor: `console:${user.username}`, body: '{"args":{}}' });
    await app.close();
  });

  it("returns 502 when the service is down", async () => {
    const { app, tokenFor } = await setup();
    const { token } = await tokenFor("VIEWER");
    const res = await app.inject({ method: "GET", url: "/api/dm/summary", headers: bearer(token) });
    expect(res.statusCode).toBe(502);
    await app.close();
  });
});
