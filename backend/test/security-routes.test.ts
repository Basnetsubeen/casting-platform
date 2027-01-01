import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { securityReview } from "../src/review.js";
import { registerSecurityRoutes } from "../src/security-routes.js";
import { buildTestApp as buildBase } from "./helpers.js";

let dir: string, socketPath: string, server: Server | undefined, seen: string[];
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "sec-routes-"));
  socketPath = path.join(dir, "security.sock");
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
      const refused = body.includes("nope");
      res.writeHead(refused ? 400 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(refused ? { message: "Unknown app" } : req.url === "/events" ? { threats: [], apps: [] } : { state: "running" }));
    });
  }).listen(socketPath, r);
});
const build = () => buildBase((app) => registerSecurityRoutes(app, { socketPath }));

describe("security routes", () => {
  it("need network.manage", async () => {
    const { app, tokenFor } = await build();
    const { token } = await tokenFor("FRONT_DESK");
    for (const [method, url] of [["GET", "/api/security"], ["PUT", "/api/security/policy"], ["POST", "/api/security/rules/update"],
      ["POST", "/api/security/isolate"], ["DELETE", "/api/security/isolate/02:00:00:00:00:01"],
      ["GET", "/api/security/approvals"], ["DELETE", "/api/security/approvals/test"], ["GET", "/api/security/incidents"], ["PUT", "/api/security/incidents/1"], ["DELETE", "/api/security/held/a.example"], ["GET", "/api/security/programs"], ["PUT", "/api/security/programs/aa"]] as const) {
      expect((await app.inject({ method, url })).statusCode).toBe(401);
      expect((await app.inject({ method, url, headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(403);
    }
  });
  it("pass the service's answers and refusals through", async () => {
    await listen();
    const { app, tokenFor } = await build();
    const headers = { authorization: `Bearer ${(await tokenFor("IT_TECHNICIAN")).token}` };
    expect((await app.inject({ url: "/api/security", headers })).json()).toEqual({ status: { state: "running" }, events: { threats: [], apps: [] } });
    const bad = await app.inject({ method: "PUT", url: "/api/security/policy", headers, payload: { networks: { port2: { apps: ["nope"] } } } });
    expect([bad.statusCode, bad.json().message]).toEqual([400, "Unknown app"]);
    await app.inject({ method: "DELETE", url: "/api/security/isolate/02:00:00:00:00:01", headers });
    await app.inject({ method: "DELETE", url: "/api/security/isolate/..%2f..%2fpolicy", headers });
    // Whoever is signed in closes it, whatever the request says.
    await app.inject({ method: "PUT", url: "/api/security/incidents/7", headers, payload: { closed: true, note: "ok", by: "someone else" } });
    expect(JSON.parse(seen.pop()!.replace("PUT /incidents/7 ", ""))).toEqual({ closed: true, note: "ok", by: expect.not.stringContaining("someone") });
    expect(seen.slice(-2)).toEqual(["DELETE /isolate/02%3A00%3A00%3A00%3A00%3A01 ", "DELETE /isolate/..%2F..%2Fpolicy "]);
  });
  it("keeps admission searches local and stamps revocation with the signed-in operator", async () => {
    await listen();
    const { app, tokenFor } = await build();
    const headers = { authorization: `Bearer ${(await tokenFor("IT_TECHNICIAN")).token}` };
    const id = "f5726d2f-94b9-4091-bd91-cfed5ea1fddd";
    const page = await app.inject({url:"/api/security/approvals?q=port5&offset=50",headers});
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(seen.pop()).toContain("GET /approvals?q=port5&offset=50");
    await app.inject({method:"DELETE",url:"/api/security/approvals/"+id,headers,payload:{by:"forged"}});
    expect(JSON.parse(seen.pop()!.replace("POST /approvals/"+id+"/revoke ",""))).toEqual({by:expect.not.stringContaining("forged")});
  });
  it("say so when the service is not running", async () => {
    const { app, tokenFor } = await build();
    const res = await app.inject({ url: "/api/security", headers: { authorization: `Bearer ${(await tokenFor("IT_TECHNICIAN")).token}` } });
    expect([res.statusCode, res.json().message]).toEqual([502, "The security service isn't running."]);
  });
});

describe("the inspection certificate", () => {
  const DAY = 86_400_000, now = 1_800_000_000_000;
  const listed = async (days: number, networks: string[], signedBy: string | null = null) => (await securityReview(async (path) => ({ status: 200, body: path === "/events" ? { threats: [] }
    : { networks: [], isolated: [], policy: { tls: { networks } }, certificate: { until: now + days * DAY, signedBy } } }), async () => new Map(), () => now).list()).items;
  it("is on the review list a month before it ends, only while it is used", async () => {
    expect(await listed(31, ["port5"])).toEqual([]);
    expect(await listed(20, [])).toEqual([]);
    expect(await listed(20, ["port5"], "Example Root")).toMatchObject([{ id: "certificate", level: "warning", title: "The SSL inspection certificate ends in 20 days", choices: [], alert: "The SSL inspection certificate ends soon" }]);
    expect(await listed(-1, ["port5"])).toMatchObject([{ level: "critical", title: "The SSL inspection certificate has ended" }]);
  });
  it("comes from the security service alone", async () => {
    await listen();
    const { app, tokenFor } = await build(), headers = { authorization: `Bearer ${(await tokenFor("IT_TECHNICIAN")).token}` };
    expect((await app.inject({ method: "POST", url: "/api/security/certificate/request", headers })).statusCode).toBe(200);
    expect((await app.inject({ method: "PUT", url: "/api/security/certificate", headers, payload: { pem: "nope" } })).json()).toEqual({ message: "Unknown app" });
    expect(seen).toEqual(["POST /certificate/request ", 'PUT /certificate {"pem":"nope"}']);
  });
});
