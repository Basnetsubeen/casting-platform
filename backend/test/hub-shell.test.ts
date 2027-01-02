import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import sensible from "@fastify/sensible";
import jwt from "@fastify/jwt";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerAudit } from "../src/audit.js";
import { credentialVersion, requireSignedIn } from "../src/auth.js";
import { registerHubShell } from "../src/fleet/hub-shell.js";
import { identityProof } from "../src/fleet/proof.js";
import { MemoryUserStore } from "../src/users.js";

// A root shell on the hub's own server. The shell service is pretended.
let dir: string, server: Server, seen: string[], left: number, hub: FastifyInstance, tokens: Record<string, string>, active: boolean;
async function start(on = true) {
  hub = Fastify(); hub.register(sensible); hub.register(jwt, { secret: "hub-secret-hub-secret-hub-secret-1" });
  hub.decorate("users", new MemoryUserStore()); registerAudit(hub);
  hub.decorate("provesCode", async (_user: unknown, code: string) => code === "123456");
  hub.decorate("provesKey", async (user: { username: string }, used: { id: string; signature: string }, challenge: string) => used.id === user.username + "-key" && used.signature === challenge);
  hub.decorate("staffSessions", { active: async () => active } as never);
  const admin = async (req: never, reply: never) => {
    await requireSignedIn(req, reply);
    const [q, r] = [req, reply] as unknown as [{ account?: { role: string } }, { sent: boolean; forbidden: () => void }];
    if (!r.sent && q.account?.role !== "ADMINISTRATOR") r.forbidden();
  };
  registerHubShell(hub, { preHandler: admin as never }, identityProof(hub), { socketPath: path.join(dir, "s.sock") }, on, 50);
  await hub.ready();
  tokens = {};
  for (const [name, role] of [["ada", "ADMINISTRATOR"], ["bea", "ADMINISTRATOR"], ["tim", "IT_TECHNICIAN"]] as const) {
    const u = await hub.users.create({ username: name, displayName: name, role, passwordHash: "scrypt$salt$x" });
    await hub.users.update(u.id, { passkeys: [{ id: name + "-key", origin: "https://hub.test", name: "k", key: "", counter: 0, addedAt: "", usedAt: null }] } as never);
    tokens[name] = hub.jwt.sign({ sub: u.id, username: name, role, version: credentialVersion(u) } as never);
  }
}
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "hub-own-")); seen = []; left = 0; active = true;
  server = createServer((req, res) => {
    req.resume().on("end", () => {
      seen.push(req.method + " " + req.url!.split("?")[0]);
      if (!req.url!.includes("/output")) return res.writeHead(200, { "content-type": "application/json" }).end('{"id":"s1"}');
      res.writeHead(200, { "content-type": "application/x-ndjson" }).write('{"at":2,"data":"aGk="}\n');
      res.on("close", () => left++);
    });
  });
  await new Promise<void>((r) => server.listen(path.join(dir, "s.sock"), r));
});
afterEach(async () => { vi.useRealTimers(); await hub.close(); server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); await rm(dir, { recursive: true, force: true }); });

const AT = "/api/fleet/hub-shell";
const as = (who: string) => ({ authorization: "Bearer " + tokens[who] });
const ask = (who = "ada") => hub.inject({ url: AT, headers: as(who) });
const prove = (payload: object, who = "ada") => hub.inject({ method: "POST", url: AT, headers: as(who), payload });
const open = (who = "ada") => hub.inject({ method: "POST", url: "/api/os-shell", headers: as(who), payload: { cols: 80, rows: 24 } });

it("isn't there until someone at the server turns it on", async () => {
  await start(false);
  expect((await ask()).json()).toEqual({ on: false });
  expect((await prove({ code: "123456" })).statusCode).toBe(409);
  expect((await open()).statusCode).toBe(404);
  expect(seen).toEqual([]);
});

it("is for administrators who prove again that it's them, each for themselves", async () => {
  await start();
  for (const call of [() => ask("tim"), () => prove({ code: "123456" }, "tim"), () => open("tim")]) expect((await call()).statusCode).toBe(403);
  expect((await hub.inject({ method: "POST", url: "/api/os-shell" })).statusCode).toBe(401);
  expect((await open()).statusCode).toBe(428);
  expect((await prove({ code: "000000" })).statusCode).toBe(400);
  expect((await open()).statusCode).toBe(428);
  expect(seen).toEqual([]);
  expect((await prove({ code: "123456" })).statusCode).toBe(204);
  expect((await open()).json()).toEqual({ id: "s1" });
  expect((await open("bea")).statusCode).toBe(428);
  expect(seen).toEqual(["POST /shells"]);
});

it("takes a passkey once for each question", async () => {
  await start();
  const asked = (await ask()).json();
  expect(asked).toMatchObject({ on: true, only: false, keys: [{ id: "ada-key", origin: "https://hub.test" }] });
  const passkey = { id: "ada-key", clientData: "x", authData: "x", signature: asked.challenge };
  expect((await prove({ passkey: { ...passkey, id: "bea-key" } }, "bea")).statusCode).toBe(400);
  expect((await prove({ passkey })).statusCode).toBe(204);
  expect((await prove({ passkey })).statusCode).toBe(400);
});

it("asks again after half an hour without typing, and after five wrong tries not for a while", async () => {
  await start();
  await prove({ code: "123456" });
  const now = Date.now();
  vi.useFakeTimers({ toFake: ["Date"], now: now + 29 * 60_000 });
  expect((await hub.inject({ method: "POST", url: "/api/os-shell/s1/input", headers: as("ada"), payload: { text: "ls\r" } })).statusCode).toBe(200);
  vi.setSystemTime(now + 58 * 60_000);
  expect((await open()).statusCode).toBe(200);
  vi.setSystemTime(now + 89 * 60_000);
  expect((await open()).statusCode).toBe(428);
  for (let i = 0; i < 5; i++) await prove({ code: "000000" });
  expect((await prove({ code: "123456" })).statusCode).toBe(429);
});

it("closes the screen when the sign-in ends", async () => {
  await start();
  await prove({ code: "123456" });
  const watching = hub.inject({ url: "/api/os-shell/s1/output", headers: as("ada") }).catch(() => null);
  await vi.waitFor(() => expect(seen).toContain("GET /shells/s1/output"));
  expect(left).toBe(0);
  active = false;
  await watching;
  await vi.waitFor(() => expect(left).toBe(1));
});
