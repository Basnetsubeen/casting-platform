import { createHash } from "node:crypto";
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
import { HubConsole, registerRemote } from "../src/fleet/remote.js";
import { registerOsShell } from "../src/os-shell.js";
import { MemoryUserStore } from "../src/users.js";

// The whole way from someone at the hub to the shell service on a hotel's device, which is pretended here.
const HOTEL = "test-hotel", KEY = "k".repeat(8);
let dir: string, device: Server, seen: string[], hub: FastifyInstance, hotel: FastifyInstance, links: HubConsole[], tokens: Record<string, string>;

const report = (path: string, payload: object, headers = {}) => hub.inject({ method: "POST", url: `/api/fleet/report/${HOTEL}${path}`, headers: { authorization: "Bearer " + KEY, ...headers }, payload });
const link = (shell: boolean) => {
  const made = new HubConsole(hotel, async (path, body) => {
    const r = await report(path, body);
    if (r.statusCode >= 300) throw Error(String(r.statusCode));
    return r.statusCode === 204 ? null : r.json();
  }, shell);
  links.push(made);
  return made;
};
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "hub-shell-")); seen = []; links = [];
  const socketPath = path.join(dir, "s.sock");
  device = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      seen.push(`${req.method} ${req.url} ${body}`);
      if (!req.url!.includes("/output")) return res.writeHead(200, { "content-type": "application/json" }).end('{"id":"s1"}');
      // Like the real one: it prints and then keeps the line open.
      res.writeHead(200, { "content-type": "application/x-ndjson" }).write('{"at":2,"data":"aGk="}\n');
    });
  });
  await new Promise<void>((r) => device.listen(socketPath, r));
  hub = Fastify(); hub.register(sensible); hub.register(jwt, { secret: "hub-secret-hub-secret-hub-secret-1" }); hub.decorate("users", new MemoryUserStore()); registerAudit(hub);
  hub.decorate("provesCode", async (_user: unknown, code: string) => code === "123456");
  // The real check is in passkeys.test.ts. Here a key's "signature" is the question it answers.
  hub.decorate("provesKey", async (user: { username: string }, used: { id: string; signature: string }, challenge: string) => used.id === user.username + "-key" && used.signature === challenge);
  const row = { id: HOTEL, name: "Test Hotel", keyHash: createHash("sha256").update(KEY).digest("hex") };
  const db = { fleetHotel: { findFirst: async () => row }, siteLicense: { findUnique: async () => null } };
  registerRemote(hub, db as never, { preHandler: requireSignedIn }, async (req, reply) => { if (req.headers.authorization !== "Bearer " + KEY) return reply.unauthorized(); });
  hub.post("/api/fleet/report/:id/next", async (_req, reply) => reply.code(204).send());
  await hub.ready();
  tokens = {};
  for (const [name, role] of [["ada", "ADMINISTRATOR"], ["bea", "ADMINISTRATOR"], ["tim", "IT_TECHNICIAN"]] as const) {
    const u = await hub.users.create({ username: name, displayName: name, role, passwordHash: "scrypt$salt$x" });
    tokens[name] = hub.jwt.sign({ sub: u.id, username: name, role, version: credentialVersion(u) } as never);
  }
  hotel = Fastify(); hotel.register(sensible); hotel.register(jwt, { secret: "hotel-secret-hotel-secret-hotel-1" }); hotel.decorate("users", new MemoryUserStore()); registerAudit(hotel);
  hotel.get("/api/auth/me", { preHandler: requireSignedIn }, async () => ({ ok: true }));
  registerOsShell(hotel, { socketPath }, 50);
  await hotel.ready();
});
afterEach(async () => {
  for (const l of links) l.close();
  await hub.close(); await hotel.close(); device.closeAllConnections();
  await new Promise<void>((r) => device.close(() => r()));
  await rm(dir, { recursive: true, force: true }); vi.useRealTimers();
});

const as = (who: string) => ({ authorization: "Bearer " + tokens[who] });
const check = () => report("/next", {}, { "x-console": "1" });
/** Opens the hotel, as its page in the hub does, with the hotel listening. */
async function visit(who = "ada", shell = true) {
  await check();
  const session = (await hub.inject({ method: "POST", url: `/api/fleet/hotels/${HOTEL}/console`, headers: as(who) })).json().session as string;
  link(shell).start();
  return session;
}
const unlock = (session: string, code: unknown = "123456", who = "ada") => hub.inject({ method: "POST", url: `/api/fleet/hotels/${HOTEL}/shell`, headers: as(who), payload: { session, code } });
const go = (session: string, method: "GET" | "POST" | "PUT" | "DELETE", path: string, who = "ada", payload?: object) => hub.inject({ method, url: `/api/fleet/remote/${session}${path}`, headers: as(who), payload });
const start = (session: string, who = "ada") => go(session, "POST", "/api/os-shell", who, { cols: 80, rows: 24 });

it("asks for a fresh code before a shell, and the device hears nothing until then", async () => {
  const s = await visit();
  for (const [m, p] of [["POST", "/api/os-shell"], ["POST", "/api/%6fs-shell"], ["GET", "/api/os-shell/s1/output"], ["POST", "/api/os-shell/s1/input"], ["DELETE", "/api/os-shell/s1"]] as const)
    expect([p, (await go(s, m, p, "ada", m === "POST" ? {} : undefined)).statusCode]).toEqual([p, 428]);
  expect(seen).toEqual([]);
  expect((await unlock(s)).statusCode).toBe(204);
  expect((await start(s)).json()).toEqual({ id: "s1" });
});

it("gives the code's shell only to the administrator whose visit it is", async () => {
  const s = await visit(), t = await visit("tim");
  expect((await unlock(t, "123456", "tim")).statusCode).toBe(403);
  expect((await unlock(s, "123456", "bea")).statusCode).toBe(410);
  expect((await unlock("made-up")).statusCode).toBe(410);
  expect((await start(t, "tim")).statusCode).toBe(428);
  // A code for one visit opens no other.
  const other = await visit("bea");
  await unlock(s);
  expect((await start(other, "bea")).statusCode).toBe(428);
  expect(seen).toEqual([]);
});

it("stops guessing, even with the right code afterwards", async () => {
  const s = await visit();
  for (const code of ["", "12", 123456, null]) expect((await unlock(s, code)).statusCode).toBe(400);
  for (let i = 0; i < 5; i++) expect((await unlock(s, "00000" + i)).statusCode).toBe(400);
  expect((await unlock(s)).statusCode).toBe(429);
  expect((await start(s)).statusCode).toBe(428);
});

const HUB = "https://hub.example.test";
const own = async (name: string, only = false) => { const u = (await hub.users.findByUsername(name))!; await hub.users.update(u.id, { passkeyOnly: only, passkeys: [{ id: name + "-key", key: "k", origin: HUB, name: "Phone", counter: 0, addedAt: "", usedAt: null }] }); };
const ask = (session: string, who = "ada", origin = HUB) => hub.inject({ url: `/api/fleet/hotels/${HOTEL}/shell?session=${session}`, headers: { ...as(who), origin } });
const answer = (session: string, signature: string, who = "ada", id = who + "-key") => hub.inject({ method: "POST", url: `/api/fleet/hotels/${HOTEL}/shell`, headers: as(who), payload: { session, passkey: { id, clientData: "c", authData: "a", signature } } });

it("takes a passkey instead of a code, once for each question", async () => {
  await own("ada"); await own("bea");
  const s = await visit(), b = await visit("bea"), { challenge, ids, only } = (await ask(s)).json();
  expect([ids, only, challenge.length]).toEqual([["ada-key"], false, 43]);
  // Another address, another person and another visit get nowhere with it.
  expect((await ask(s, "ada", "https://elsewhere.test")).json()).toEqual({ ids: [], only: false });
  expect((await ask(s, "bea")).statusCode).toBe(410);
  expect((await answer(b, challenge, "bea")).statusCode).toBe(400);
  const second = (await ask(s)).json().challenge as string;
  expect((await answer(s, challenge)).statusCode).toBe(400);
  expect((await answer(s, second)).statusCode).toBe(400);
  expect((await start(s)).statusCode).toBe(428);
  const third = (await ask(s)).json().challenge as string;
  expect((await answer(s, third)).statusCode).toBe(204);
  expect((await answer(s, third)).statusCode).toBe(400);
  expect((await start(s)).json()).toEqual({ id: "s1" });
});

it("refuses a code from someone who only signs in with a passkey", async () => {
  await own("ada", true);
  const s = await visit();
  expect((await ask(s)).json().only).toBe(true);
  expect((await unlock(s)).statusCode).toBe(400);
  expect((await start(s)).statusCode).toBe(428);
  expect((await answer(s, (await ask(s)).json().challenge)).statusCode).toBe(204);
});

it("forgets a question after five minutes, and keeps technicians out", async () => {
  await own("ada"); await own("tim");
  const s = await visit(), t = await visit("tim"), { challenge } = (await ask(s)).json();
  expect((await ask(t, "tim")).statusCode).toBe(403);
  vi.useFakeTimers({ now: Date.now() + 5 * 60_000 + 1, toFake: ["Date"] });
  await check();
  expect((await answer(s, challenge)).statusCode).toBe(400);
});

it("stays shut at a hotel that hasn't switched it on, whatever the hub says", async () => {
  const s = await visit("ada", false);
  await unlock(s);
  const r = await start(s);
  expect([r.statusCode, r.json().message]).toEqual([403, expect.stringContaining("aurora hub-shell on")]);
  expect(seen).toEqual([]);
});

it("answers each look at the screen, and keeps every person's shell apart", async () => {
  const s = await visit(), b = await visit("bea");
  await unlock(s); await unlock(b, "123456", "bea");
  const r = await go(s, "GET", "/api/os-shell/s1/output?from=0");
  expect([r.statusCode, r.headers["content-type"], r.body]).toEqual([200, expect.stringContaining("application/x-ndjson"), '{"at":2,"data":"aGk="}\n']);
  await go(b, "GET", "/api/os-shell/s1/output?from=0&owner=hub:ada", "bea");
  expect(seen.map((l) => new URL("http://x" + l.split(" ")[1]).searchParams.getAll("owner"))).toEqual([["hub:ada"], ["hub:bea"]]);
});

it("asks again after thirty minutes without typing, though the page is still open", async () => {
  const s = await visit();
  await unlock(s);
  vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
  const later = async (minutes: number) => { vi.setSystemTime(Date.now() + minutes * 60_000); await check(); return (await go(s, "GET", "/api/os-shell/s1/output")).statusCode; };
  expect([await later(9), await later(9), await later(9)]).toEqual([200, 200, 200]);
  await go(s, "POST", "/api/os-shell/s1/input", "ada", { text: "l" });
  expect([await later(9), await later(9), await later(9), await later(9)]).toEqual([200, 200, 200, 428]);
});

it("records on both sides who opened a shell, and never what was typed", async () => {
  const s = await visit();
  await unlock(s); await start(s);
  await go(s, "POST", "/api/os-shell/s1/input", "ada", { text: "hunter2" });
  await go(s, "PUT", "/api/os-shell/s1/size", "ada", { cols: 90, rows: 30 });
  await vi.waitFor(async () => {
    const hubSide = (await hub.users.listAudit(50)).map((a) => a.target), hotelSide = (await hotel.users.listAudit(50)).map((a) => a.username + " " + a.route);
    expect(hubSide).toEqual(expect.arrayContaining([`/api/fleet/hotels/${HOTEL}/shell`, `/api/fleet/hotels/${HOTEL}/console/os-shell`]));
    expect(hotelSide).toContain("hub:ada /api/os-shell");
    const all = JSON.stringify([hubSide, hotelSide]);
    for (const no of ["/input", "/size", "hunter2", "123456", s]) expect(all).not.toContain(no);
  });
});
