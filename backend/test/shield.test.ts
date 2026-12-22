import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import cors from "@fastify/cors";
import { afterEach, expect, it, vi } from "vitest";
import { securityFindings } from "../src/alerts/security.js";
import { requirePermission } from "../src/auth.js";
import { allowedOrigin } from "../src/cors-origin.js";
import { hashPassword } from "../src/passwords.js";
import { DEVICE_ROUTES, registerProtection, registerShield } from "../src/shield.js";
import { signingKey } from "../src/signing-key.js";
import { registerUserRoutes } from "../src/user-routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const GUEST = "10.10.20.50", OUTSIDE = "203.0.113.9", STAFF = "203.0.113.77";
let clock = 1_000_000;
const site = (opts: Parameters<typeof registerShield>[1] = {}) => buildTestApp((app) => {
  app.register(cors, () => (req, done) => done(null, { origin: allowedOrigin(req) }));
  registerShield(app, { property: true, now: () => clock, ...opts });
  registerUserRoutes(app);
  registerProtection(app, { auditEvent: { count: async () => 0, groupBy: async () => [] } } as never);
  app.get("/api/tv/home", async () => ({ ok: true }));
  app.get("/api/ops/secret", { preHandler: requirePermission("system.view") }, async () => ({ ok: true }));
});
afterEach(() => { clock = 1_000_000; vi.unstubAllEnvs(); });

it("refuses staff routes from guest Wi-Fi even with a valid staff session, and keeps guest pages open", async () => {
  const { app, tokenFor } = await site();
  const { token } = await tokenFor("ADMINISTRATOR");
  const get = (url: string, remoteAddress: string, method: "GET" | "HEAD" = "GET") => app.inject({ url, method, remoteAddress, headers: bearer(token) });
  expect((await get("/api/ops/secret", GUEST)).statusCode).toBe(403);
  expect((await get("/api/ops/secret", "::ffff:" + GUEST)).statusCode).toBe(403);
  expect((await get("/api/ops/secret", GUEST, "HEAD")).statusCode).toBe(403);
  expect((await app.inject({ method: "POST", url: "/api/auth/login", remoteAddress: GUEST, payload: { username: "a", password: "b" } })).statusCode).toBe(403);
  expect((await get("/api/tv/home", GUEST)).statusCode).toBe(200);
  expect((await get("/api/ops/secret", OUTSIDE)).statusCode).toBe(200);
  await app.close();
});

it("accepts staff routes only through the console on the appliance", async () => {
  const { app, tokenFor } = await site({ consoleOnly: true });
  const { token } = await tokenFor("ADMINISTRATOR");
  expect((await app.inject({ url: "/api/ops/secret", remoteAddress: OUTSIDE, headers: bearer(token) })).statusCode).toBe(403);
  expect((await app.inject({ url: "/api/ops/secret", remoteAddress: "127.0.0.1", headers: bearer(token) })).statusCode).toBe(200);
  expect((await app.inject({ url: "/api/tv/home", remoteAddress: OUTSIDE })).statusCode).toBe(200);
  await app.close();
});

it("blocks a scanner after three trap addresses, records it once, and lets it back later or on request", async () => {
  const { app, store, tokenFor } = await site();
  const { token } = await tokenFor("ADMINISTRATOR");
  const home = () => app.inject({ url: "/api/tv/home", remoteAddress: OUTSIDE });
  for (const url of ["/.env", "/wp-login.php"]) expect((await app.inject({ url, remoteAddress: OUTSIDE })).statusCode).toBe(404);
  expect((await home()).statusCode).toBe(200);
  await app.inject({ url: "/x/%2e%2e/%2e%2e/etc/passwd", remoteAddress: OUTSIDE });
  expect((await home()).statusCode).toBe(403);
  expect((await app.inject({ url: "/api/tv/home", remoteAddress: STAFF })).statusCode).toBe(200);
  expect(await store.listAudit(10)).toMatchObject([{ username: "aurora-shield", method: "BLOCK", route: "security/trap", target: OUTSIDE }]);

  const call = (url: string, payload?: object) => app.inject({ url, method: payload ? "POST" : "GET", payload, headers: bearer(token) });
  expect((await call("/api/ops/protection")).json().blocked).toMatchObject([{ address: OUTSIDE, reason: "trap" }]);
  expect((await call("/api/ops/protection/unblock", { address: OUTSIDE })).statusCode).toBe(204);
  expect((await call("/api/ops/protection/unblock", { address: OUTSIDE })).statusCode).toBe(404);
  expect((await home()).statusCode).toBe(200);

  for (let i = 0; i < 3; i++) await app.inject({ url: "/.git/config", remoteAddress: OUTSIDE });
  expect((await home()).statusCode).toBe(403);
  clock += 15 * 60_000;
  expect((await home()).statusCode).toBe(200);
  await app.close();
});

it("never blocks the console, whatever passes through it", async () => {
  const { app } = await site();
  for (let i = 0; i < 1300; i++) await app.inject({ url: "/.env", remoteAddress: "127.0.0.1" });
  expect((await app.inject({ url: "/api/tv/home", remoteAddress: "127.0.0.1" })).statusCode).toBe(200);
  await app.close();
});

it("blocks one person behind the console and leaves their colleagues working", async () => {
  const { app, tokenFor } = await site({ consoleOnly: true });
  const { token } = await tokenFor("ADMINISTRATOR");
  const via = (from: string, url: string) => app.inject({ url, remoteAddress: "127.0.0.1", headers: { ...bearer(token), "x-forwarded-for": "1.2.3.4, " + from } });
  for (let i = 0; i < 3; i++) await via(OUTSIDE, "/.env");
  expect((await via(OUTSIDE, "/api/ops/secret")).statusCode).toBe(403);
  expect((await via(STAFF, "/api/ops/secret")).statusCode).toBe(200);
  await app.close();
});

it("slows a flood from one device without touching the others", async () => {
  const { app } = await site();
  const home = (remoteAddress: string) => app.inject({ url: "/api/tv/home", remoteAddress });
  for (let i = 0; i < 1200; i++) await home(OUTSIDE);
  const over = await home(OUTSIDE);
  expect([over.statusCode, over.headers["retry-after"]]).toEqual([429, "60"]);
  expect((await home(STAFF)).statusCode).toBe(200);
  clock += 60_000;
  expect((await home(OUTSIDE)).statusCode).toBe(200);
  await app.close();
});

it("stops one device guessing across many accounts without locking out other staff", async () => {
  const { app, store } = await site();
  await store.create({ username: "amy", displayName: "Amy", passwordHash: await hashPassword("a-good-long-password"), role: "VIEWER" });
  const login = (from: string, username: string, password: string) =>
    app.inject({ method: "POST", url: "/api/auth/login", remoteAddress: "127.0.0.1", headers: { "x-forwarded-for": from }, payload: { username, password } });
  for (let i = 0; i < 20; i++) expect((await login(OUTSIDE, "user" + i, "guess")).statusCode).toBe(401);
  expect((await login(OUTSIDE, "amy", "a-good-long-password")).statusCode).toBe(429);
  expect((await login(STAFF, "amy", "a-good-long-password")).statusCode).toBe(200);
  await app.close();
});

it("answers pages from this machine only, not other websites", async () => {
  const { app } = await site();
  const ask = async (origin: string) => (await app.inject({ url: "/api/tv/home", headers: { origin, host: "10.0.0.5:4000" } })).headers;
  expect((await ask("http://10.0.0.5:5173"))["access-control-allow-origin"]).toBe("http://10.0.0.5:5173");
  expect((await ask("https://evil.example"))["access-control-allow-origin"]).toBeUndefined();
  expect((await ask("null"))["access-control-allow-origin"]).toBeUndefined();
  vi.stubEnv("CORS_ORIGINS", "https://tv.example.org/, https://b.example");
  expect((await ask("https://tv.example.org"))["access-control-allow-origin"]).toBe("https://tv.example.org");
  expect(await ask("https://evil.example")).toMatchObject({ "x-content-type-options": "nosniff", "x-frame-options": "DENY" });
  await app.close();
});

it("never signs sessions with a public example key", () => {
  for (const value of ["", "change-me-in-production", "change-me-to-a-long-random-value"]) {
    const key = signingKey(value);
    expect(key.weak).toBe(true);
    expect(key.secret).not.toBe(value);
    expect(key.secret.length).toBeGreaterThan(32);
  }
  expect(signingKey("x".repeat(40))).toEqual({ secret: "x".repeat(40), weak: false });
  expect(signingKey("short-but-private")).toEqual({ secret: "short-but-private", weak: true });
});

it("raises urgent alerts for signs of a break-in and stays quiet about sites that don't report them", () => {
  const base = { at: 1, login: 0, denied: 0, ssh: 0, firewall: "drop" as const };
  expect(securityFindings(base)).toEqual({ conditions: [], skipped: [] });
  expect(securityFindings({ ...base, blocked: 1, changed: 2, suspicious: 1 }).conditions.map((c) => [c.key, c.severity]))
    .toEqual([["security:blocked", "warning"], ["security:changed", "warning"], ["security:suspicious", "critical"]]);
  expect(securityFindings({ ...base, suspicious: null }).skipped).toEqual(["security:suspicious"]);
});

it("lists only real device routes, and none that carry a staff guard", () => {
  const src = path.resolve(__dirname, "../src");
  const code = readdirSync(src, { recursive: true }).map(String).filter((f) => f.endsWith(".ts") && !f.endsWith(" 2.ts") && !f.startsWith("fleet"))
    .map((f) => readFileSync(path.join(src, f), "utf8")).join("\n");
  for (const route of DEVICE_ROUTES) {
    const [method, url] = route.split(" ");
    const at = code.indexOf(`"${url}"`);
    expect(at, route).toBeGreaterThan(0);
    const call = new RegExp(`\\.${method.toLowerCase()}\\(\\s*"${url.replace(/[/]/g, "\\/")}",([^=]*)=>`).exec(code);
    if (call) expect(call[1], route).not.toMatch(/requirePermission|requireSignedIn|requireAny/);
  }
});
