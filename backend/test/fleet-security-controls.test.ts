import Fastify from "fastify";
import sensible from "@fastify/sensible";
import jwt from "@fastify/jwt";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { it, afterEach, expect, vi } from "vitest";
import { credentialVersion } from "../src/auth.js";
import { registerAudit } from "../src/audit.js";
import { factorVersion } from "../src/fleet/authority.js";
import { forwardAudit } from "../src/fleet/audit-export.js";
import { registerFleet } from "../src/fleet/routes.js";
import { PrismaUserStore, type UserRecord } from "../src/users.js";
import { registerUserRoutes } from "../src/user-routes.js";
import { bearer } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL;
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
async function fixture() {
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_scope_test");
  const db = new PrismaClient({ datasourceUrl: url }), app = Fastify();
  const store = new PrismaUserStore(db);
  app.register(sensible);
  app.register(jwt, { secret: randomBytes(32).toString("hex") });
  app.decorate("users", store);
  registerAudit(app);
  registerUserRoutes(app, { fleet: true, mfaKey: randomBytes(32) });
  registerFleet(app, db);
  await app.ready();
  const tag = randomUUID().slice(0, 8);
  async function make(name: string, role: UserRecord["role"] = "ADMINISTRATOR") {
    const user = await store.create({ username: tag + name, displayName: name, role, passwordHash: "scrypt$" + randomUUID() + "$unused" });
    return store.update(user.id, { mfaSecret: "sealed" });
  }
  const a = await make("primary"), r = await make("review"), other = await make("third"), guest = await make("viewer","VIEWER");
  vi.stubEnv("FLEET_RECOVERY_ADMIN_ID", a.id).stubEnv("FLEET_ADMIN_TOTP", "A".repeat(32))
    .stubEnv("FLEET_REVIEWER_ID", r.id).stubEnv("FLEET_REVIEWER_TOTP", "B".repeat(32));
  const sign = (u: UserRecord) => bearer(app.jwt.sign({
    sub: u.id, role: u.role, version: credentialVersion(u), mfa: true, factor: factorVersion(u.id),
  }));
  const admin = sign(a), review = sign(r), viewer = sign(guest);
  const post = (url: string, payload: object, headers = admin) => app.inject({ method: "POST", url, headers, payload });
  const cleanup = async () => {
    await app.close();
    await db.fleetTask.deleteMany({ where: { hotelId: { startsWith: tag } } });
    await db.supportPeer.deleteMany({ where: { hotelId: { startsWith: tag } } });
    await db.fleetHotel.deleteMany({ where: { id: { startsWith: tag } } });
    await db.user.deleteMany({ where: { username: { startsWith: tag } } });
    await db.auditEvent.deleteMany({ where: { OR: [{ username: { startsWith: tag } }, { target: { contains: tag } }] } });
    await db.$disconnect();
  };
  return { app, store, admin, review, guest, viewer, other, sign, tag, db, post, cleanup };
}

it.skipIf(!url)("requires independent one-use approval for administrator access and invalidates earlier sessions", async () => {
  const { app, db, admin, review, viewer, guest, store, other, sign, post, tag, cleanup } = await fixture();
  const user = "/api/users/" + guest.id;
  const edit = (payload: object, headers = admin) => app.inject({ method: "PATCH", url: user, payload, headers });
  const promotion = { role: "ADMINISTRATOR" };
  try {
    expect((await edit(promotion, viewer)).statusCode).toBe(403);
    expect((await edit(promotion, sign(other))).statusCode).toBe(403);
    expect((await edit(promotion)).statusCode).toBe(409);
    expect((await edit(promotion, review)).statusCode).toBe(202);
    expect((await store.findById(guest.id))?.role).toBe("VIEWER");
    expect((await edit({ ...promotion, email: "different@example.com" })).statusCode).toBe(409);
    await store.update(guest.id, { displayName: "New name" });
    expect((await edit(promotion)).statusCode).toBe(409);
    expect((await edit(promotion, review)).statusCode).toBe(202);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301000);
    expect((await edit(promotion)).statusCode).toBe(409);
    clock.mockRestore();
    expect((await edit(promotion, review)).statusCode).toBe(202);
    const results = await Promise.all([edit(promotion), edit(promotion)]);
    expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect((await app.inject({ url: "/api/auth/me", headers: viewer })).statusCode).toBe(401);
    expect((await edit({ active: false })).statusCode).toBe(409);
    expect((await edit({ email: "new@example.org" })).statusCode).toBe(409);
    expect((await post(user + "/unlock", {})).statusCode).toBe(409);
    expect((await post(user + "/mfa/reset", {})).statusCode).toBe(409);
    const password = randomUUID();
    expect((await post(user + "/password", { password })).statusCode).toBe(409);
    expect((await post(user + "/password", { password: "" }, review)).statusCode).toBe(202);
    expect((await post(user + "/password", { password })).statusCode).toBe(204);
    expect((await post(user + "/mfa/reset", {}, review)).statusCode).toBe(202);
    expect((await post(user + "/mfa/reset", {})).statusCode).toBe(204);
    expect((await store.findById(guest.id))?.mfaSecret).toBeNull();
    const demote = { role: "VIEWER", fleetAccess: { mode: "all" } };
    expect((await edit(demote, review)).statusCode).toBe(202);
    expect((await edit(demote)).statusCode).toBe(200);
    expect((await edit(promotion)).statusCode).toBe(409);
    const add = { username: tag + "admin", displayName: "Ops", ...promotion };
    expect((await post("/api/users", add, review)).statusCode).toBe(202);
    expect((await post("/api/users", { ...add, password })).statusCode).toBe(201);
    const audit = await db.auditEvent.findMany({ where: { username: { startsWith: tag } } });
    for (const method of ["REVIEW","AUTHORIZE"]) expect(audit.some(e => e.method === method && e.route === "/fleet/consent/privilege")).toBe(true);
    expect(JSON.stringify(audit)).not.toContain(password);
  } finally { await cleanup(); }
}, 20000);

it.skipIf(!url)("contains only live evidence at the reporting hotel, blocks re-entry and requires a clean observation and ticket", async () => {
  const { app, db, admin, viewer, other, post, tag, cleanup } = await fixture();
  const key = () => randomBytes(32).toString("base64");
  const relay = randomBytes(32).toString("hex");
  vi.stubEnv("FLEET_WG_TOKEN", relay).stubEnv("FLEET_WG_PUBLIC_KEY", key()).stubEnv("FLEET_WG_ENDPOINT","relay.example:51820");
  const root = "/api/fleet/hotels", id = tag + "-first";
  const grant = () => ({ action: "grant", key: key(), username: other.username, minutes: 15, port: 443, reason: "Ticket 474" });
  const feed = async () => (await app.inject({ url: "/api/fleet/support/relay", headers: bearer(relay) })).json();
  try {
    const setup = async (hotel: string) => {
      const added = await post(root, { id: hotel, name: "Test", region: "QA" });
      const path = root + "/" + hotel + "/access";
      expect((await post(path, { action: "enroll", reason: "Ticket 123", key: key() })).statusCode).toBe(200);
      expect((await post(path, grant())).statusCode).toBe(200);
      return bearer(added.json().key);
    };
    const device = await setup(id);
    await setup(tag + "-other");
    const path = root + "/" + id;
    const report = async (patch: object, simulated = false) => {
      await new Promise(r => setTimeout(r, 4));
      const at = Date.now();
      const response = await post("/api/fleet/report/" + id, {
        version: 1, captured: new Date(at).toISOString(), rooms: [], devices: [], controls: [],
        signals: { checkedAt: at, services: [{ id: "backend", state: "up" }], ...(simulated && { simulated }) },
        security: { at, firewall: "drop", login: 0, denied: 0, ssh: 0, suspicious: 0, changed: 0, ...patch },
      }, device);
      expect(response.statusCode, response.body).toBe(204);
    };
    await report({ suspicious: 1 }, true);
    await report({ suspicious: 1, at: Date.now() - 91000 });
    await report({ login: 150 });
    expect((await feed()).grants).toHaveLength(2);
    const task = await db.fleetTask.create({ data: {
      id: randomUUID(), actor: other.username, actorId: other.id, hotelId: id, slot: id, state: "queued",
      kind: "restart", target: "test", payload: {}, expires: new Date(Date.now() + 60000),
    } });
    await report({ suspicious: 1 });
    expect(await db.fleetTask.findUnique({ where: { id: task.id } })).toMatchObject({ state: "cancelled", slot: null });
    await report({ suspicious: 2 });
    expect((await feed()).grants).toHaveLength(1);
    expect(await db.auditEvent.count({ where: { method: "CONTAIN", target: { contains: id } } })).toBe(1);
    expect((await post(path + "/access", grant())).statusCode).toBe(409);
    expect((await post(path + "/console", {})).json().message).toContain("suspended");
    const data = (await app.inject({ url: root + "/portfolio/security?q=" + id, headers: admin })).json();
    const { heldAt } = data.rows[0];
    expect(heldAt).toBeTruthy();
    const release = (who = admin) => post(path + "/security/release", { heldAt, ticket: "INC-92" }, who);
    expect((await release(viewer)).statusCode).toBe(403);
    expect((await release()).statusCode).toBe(409);
    await report({}, true);
    expect((await release()).statusCode).toBe(409);
    await report({});
    expect((await release()).statusCode).toBe(200);
    expect((await release()).statusCode).toBe(409);
    expect((await feed()).grants).toHaveLength(1);
    expect((await post(path + "/access", grant())).statusCode).toBe(200);
    await report({ firewall: "changed" });
    expect((await feed()).grants).toHaveLength(1);
    expect((await release()).statusCode).toBe(409);
  } finally { await cleanup(); }
}, 20000);

it.skipIf(!url)("exports scoped time ranges as checksummed, redacted NDJSON and audits each download", async () => {
  const { db, viewer, post, tag, cleanup } = await fixture();
  const path = "/api/fleet/audit/export";
  const from = new Date("2023-05-01T00:00:00Z"), until = new Date(+from + 60000);
  const range = { from: from.toISOString(), until: until.toISOString() };
  try {
    const data = { at: from, username: tag, method: "POST", route: "/api/fleet/hotels/:id?secret=hidden", status: 200, target: "private-value" };
    await db.auditEvent.createMany({ data: [{ ...data, at: until }, data, { ...data,
      route: "/fleet/security/release", target: JSON.stringify({ site: tag, ticket: "INC-10", token: "sensitive" }) }] });
    expect((await post(path, range, viewer)).statusCode).toBe(403);
    expect((await post(path, { ...range, until: range.from })).statusCode).toBe(400);
    const file = await post(path, range);
    expect(file.statusCode).toBe(200);
    expect(file.headers["cache-control"]).toBe("no-store");
    const sha = createHash("sha256").update(file.rawPayload).digest("hex");
    expect(file.headers["x-audit-sha256"]).toBe(sha);
    expect(file.body).not.toMatch(/hidden|private-value|sensitive/);
    const events = file.body.trim().split("\n").map(line => JSON.parse(line));
    expect(events).toHaveLength(2);
    expect(events[0].id < events[1].id).toBe(true);
    expect(file.body).toContain("INC-10");
    expect(await db.auditEvent.count({ where: { method: "EXPORT", target: { contains: sha } } })).toBe(1);
    const since = new Date("2040-01-01T00:00:00.000Z");
    const event = await db.auditEvent.create({ data: { ...data, at: since } });
    const sink = vi.fn(async (_url: string | URL | Request, options?: RequestInit) => {
      expect(options?.redirect).toBe("error");
      expect(options?.body).not.toContain("private-value");
      const digest = createHash("sha256").update(String(options?.body)).digest("hex");
      return new Response(null, { status: 204, headers: { "X-Audit-SHA256": digest } });
    });
    vi.stubEnv("FLEET_AUDIT_URL","http://collector.invalid").stubEnv("FLEET_AUDIT_TOKEN", randomUUID())
      .stubEnv("FLEET_AUDIT_FROM", since.toISOString());
    await expect(forwardAudit(db, sink)).rejects.toThrow();
    expect(sink).not.toHaveBeenCalled();
    vi.stubEnv("FLEET_AUDIT_URL","https://collector.invalid");
    sink.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(forwardAudit(db, sink)).rejects.toThrow();
    await expect(forwardAudit(db, sink)).rejects.toThrow();
    expect((await db.auditEvent.findUniqueOrThrow({ where: { id: event.id } })).exportedAt).toBeNull();
    expect(await forwardAudit(db, sink)).toBe(1);
    expect(await forwardAudit(db, sink)).toBe(0);
    expect(sink).toHaveBeenCalledTimes(3);
  } finally { await cleanup(); }
});
