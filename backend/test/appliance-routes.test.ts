import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerApplianceRoutes } from "../src/appliance-routes.js";
import { buildTestApp as buildBase } from "./helpers.js";

let dir: string, socketPath: string, server: Server | undefined, seen: string[];
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "dev-routes-"));
  socketPath = path.join(dir, "status.sock");
  seen = [];
});
afterEach(async () => {
  if (server) { server.closeAllConnections(); await new Promise<void>((r) => server!.close(() => r())); }
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});
const listen = () => new Promise<void>((r) => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      seen.push(`${req.method} ${req.url} ${body}`);
      res.writeHead(body.includes("port2") ? 409 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(body.includes("port2") ? { message: "This port can’t blink." } : req.url === "/history" ? [] : { ok: true }));
    });
  }).listen(socketPath, r);
});
const build = () => buildBase((app) => registerApplianceRoutes(app, { socketPath }));

describe("appliance routes", () => {
  it("need network.manage", async () => {
    const { app, tokenFor } = await build();
    const { token } = await tokenFor("FRONT_DESK");
    for (const [method, url] of [["GET", "/api/appliance"], ["POST", "/api/appliance/locate"], ["POST", "/api/appliance/test"], ["PUT", "/api/appliance/pin"],
      ["GET", "/api/appliance/services"], ["GET", "/api/appliance/processes"], ["GET", "/api/appliance/logs"], ["POST", "/api/appliance/services/cms/restart"], ["POST", "/api/appliance/restart"]] as const) {
      expect((await app.inject({ method, url })).statusCode).toBe(401);
      expect((await app.inject({ method, url, headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(403);
    }
  });
  it("pass answers and refusals through, and keep the console-only actions on the console", async () => {
    await listen();
    const { app, tokenFor } = await build();
    const headers = { authorization: `Bearer ${(await tokenFor("IT_TECHNICIAN")).token}` };
    expect((await app.inject({ url: "/api/appliance", headers })).json()).toEqual({ status: { ok: true }, history: [] });
    const refused = await app.inject({ method: "POST", url: "/api/appliance/locate", headers, payload: { minutes: 1, portId: "port2" } });
    expect([refused.statusCode, refused.json().message]).toEqual([409, "This port can’t blink."]);
    await app.inject({ method: "PUT", url: "/api/appliance/pin", headers, payload: { pin: "482913" } });
    expect(seen.at(-1)).toBe('PUT /pin {"pin":"482913"}');
    expect((await app.inject({ method: "POST", url: "/api/appliance/network/reset", headers, payload: {} })).statusCode).toBe(404);
  });
  it("let network staff read what runs, and only administrators restart it", async () => {
    await listen();
    const { app, tokenFor } = await build();
    const as = async (role: "IT_TECHNICIAN" | "ADMINISTRATOR") => ({ authorization: `Bearer ${(await tokenFor(role)).token}` });
    const technician = await as("IT_TECHNICIAN"), admin = await as("ADMINISTRATOR");
    await app.inject({ url: "/api/appliance/logs?service=backend&lines=20", headers: technician });
    expect(seen).toEqual(["GET /logs?service=backend&lines=20 "]);
    for (const url of ["/api/appliance/services/cms/restart", "/api/appliance/restart"]) expect((await app.inject({ method: "POST", url, headers: technician, payload: {} })).statusCode).toBe(403);
    expect(seen).toHaveLength(1);
    await app.inject({ method: "POST", url: "/api/appliance/services/..%2Fnetwork%2Freset/restart", headers: admin, payload: {} });
    await app.inject({ method: "POST", url: "/api/appliance/restart", headers: admin, payload: { from: "reset button" } });
    expect(seen.slice(1)).toEqual(["POST /services/..%2Fnetwork%2Freset/restart {}", 'POST /restart {"from":"staff console"}']);
  });
  it("say so when the service is not running", async () => {
    const { app, tokenFor } = await build();
    const res = await app.inject({ url: "/api/appliance", headers: { authorization: `Bearer ${(await tokenFor("IT_TECHNICIAN")).token}` } });
    expect([res.statusCode, res.json().message]).toEqual([502, "The device status service isn’t running."]);
  });
});
