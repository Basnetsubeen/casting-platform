import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerAudit } from "../src/audit.js";
import { registerOsShell } from "../src/os-shell.js";
import { buildTestApp as buildBase } from "./helpers.js";

let dir: string, socketPath: string, server: Server, seen: string[], left: number;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "shell-"));
  socketPath = path.join(dir, "s.sock"); seen = []; left = 0;
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      seen.push(`${req.method} ${req.url} ${body}`);
      if (req.url!.includes("/gone")) return res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ message: "That shell has ended." }));
      if (!req.url!.includes("/output")) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "s1" }));
      res.writeHead(200, { "content-type": "application/x-ndjson" }).write('{"at":2,"data":"aGk="}\n');
      res.on("close", () => left++);
    });
  });
  await new Promise<void>((r) => server.listen(socketPath, r));
});
afterEach(async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); await rm(dir, { recursive: true, force: true }); });
const build = () => buildBase((app) => { registerAudit(app); registerOsShell(app, { socketPath }, 50); });
const ROUTES = [["POST", "/api/os-shell"], ["GET", "/api/os-shell/s1/output"], ["POST", "/api/os-shell/s1/input"], ["PUT", "/api/os-shell/s1/size"], ["DELETE", "/api/os-shell/s1"]] as const;

describe("root shell", () => {
  it("is for administrators only, and nothing reaches the device otherwise", async () => {
    const { app, tokenFor } = await build();
    for (const role of ["IT_TECHNICIAN", "FRONT_DESK", "CONTENT_EDITOR", "VIEWER", "SITE_STAFF"] as const) {
      const { token } = await tokenFor(role);
      for (const [method, url] of ROUTES) expect([role, url, (await app.inject({ method, url, headers: { authorization: `Bearer ${token}` } })).statusCode]).toEqual([role, url, 403]);
    }
    for (const [method, url] of ROUTES) expect((await app.inject({ method, url })).statusCode).toBe(401);
    expect(seen).toEqual([]);
  });

  it("says whose shell it is itself, whatever the request claims", async () => {
    const { app, tokenFor } = await build();
    const { token, user } = await tokenFor("ADMINISTRATOR"), headers = { authorization: `Bearer ${token}` };
    expect((await app.inject({ method: "POST", url: "/api/os-shell?owner=other", headers, payload: { cols: 80, rows: 24, owner: "other" } })).json()).toEqual({ id: "s1" });
    await app.inject({ method: "POST", url: "/api/os-shell/s1/input?owner=other", headers, payload: { text: "ls\r" } });
    await app.inject({ method: "POST", url: "/api/os-shell/x%3Fowner=other&/input", headers, payload: { text: "ls\r" } });
    expect(seen.map((s) => new URL("http://x" + s.split(" ")[1]).searchParams.getAll("owner"))).toEqual([[user.id], [user.id], [user.id]]);
  });

  it("records who opened and closed one, not every key", async () => {
    const { app, tokenFor } = await build();
    const { token } = await tokenFor("ADMINISTRATOR"), headers = { authorization: `Bearer ${token}` };
    for (const [method, url] of ROUTES.filter(([m]) => m !== "GET")) await app.inject({ method, url, headers, payload: { text: "secret" } });
    await expect.poll(async () => (await app.users.listAudit(50)).map((a) => a.method + " " + a.route).sort()).toEqual(["DELETE /api/os-shell/:id", "POST /api/os-shell"]);
    const audit = JSON.stringify(await app.users.listAudit(50));
    expect(audit).not.toContain("/input"); expect(audit).not.toContain("secret");
  });

  it("shows output as it comes, and closes the screen when the account may no longer have it", async () => {
    const { app, tokenFor } = await build();
    const { token, user } = await tokenFor("ADMINISTRATOR"), base = await app.listen({ port: 0, host: "127.0.0.1" });
    const res = await fetch(base + "/api/os-shell/s1/output?from=0", { headers: { authorization: `Bearer ${token}` } }), reader = res.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('{"at":2,"data":"aGk="}\n');
    expect(res.headers.get("cache-control")).toContain("no-transform");
    await new Promise((r) => setTimeout(r, 150));
    expect(left).toBe(0);
    await app.users.update(user.id, { role: "IT_TECHNICIAN" });
    await expect(reader.read()).rejects.toThrow();
    await expect.poll(() => left).toBe(1);
  });

  it("lets go of the device when the page leaves", async () => {
    const { app, tokenFor } = await build();
    const { token } = await tokenFor("ADMINISTRATOR"), base = await app.listen({ port: 0, host: "127.0.0.1" }), page = new AbortController();
    await fetch(base + "/api/os-shell/s1/output", { headers: { authorization: `Bearer ${token}` }, signal: page.signal });
    page.abort();
    await expect.poll(() => left).toBe(1);
  });

  it("passes on that a shell has ended, and says when the device has no shell service", async () => {
    const { app, tokenFor } = await build();
    const { token } = await tokenFor("ADMINISTRATOR"), headers = { authorization: `Bearer ${token}` };
    const gone = await app.inject({ url: "/api/os-shell/gone/output", headers });
    expect([gone.statusCode, gone.json().message]).toEqual([404, "That shell has ended."]);
    server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r()));
    for (const [method, url] of ROUTES) expect((await app.inject({ method, url, headers })).statusCode).toBe(502);
    await new Promise<void>((r) => server.listen(socketPath, r));
  });
});
