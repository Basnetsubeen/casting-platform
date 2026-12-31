import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterEach, expect, it, vi } from "vitest";
import { credentialVersion } from "../src/auth.js";
import { factorVersion } from "../src/fleet/authority.js";
import { registerFleet } from "../src/fleet/routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL;
const root = "/api/fleet/hotels/";
const move = "portfolio/move";
afterEach(() => vi.unstubAllEnvs());

it.skipIf(!url)("reviews transfers against live access, fails closed and never resurrects an old support grant", async () => {
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_scope_test");
  const db = new PrismaClient({ datasourceUrl: url });
  const { app, tokenFor, store } = await buildTestApp((a) => registerFleet(a, db));
  const admin = await tokenFor("ADMINISTRATOR"), reviewer = await tokenFor("ADMINISTRATOR");
  const other = await tokenFor("ADMINISTRATOR"), tech = await tokenFor("IT_TECHNICIAN");
  const viewer = await tokenFor("VIEWER"), staff = await tokenFor("SITE_STAFF");
  const id = randomUUID(), neighbor = randomUUID(), old = randomUUID(), next = randomUUID();
  const key = () => randomBytes(32).toString("base64");
  const token = randomBytes(32).toString("hex");
  vi.stubEnv("FLEET_WG_PUBLIC_KEY", key()).stubEnv("FLEET_WG_TOKEN", token)
    .stubEnv("FLEET_WG_ENDPOINT", "relay.example:51820")
    .stubEnv("FLEET_RECOVERY_ADMIN_ID", admin.user.id).stubEnv("FLEET_ADMIN_TOTP", "A".repeat(32))
    .stubEnv("FLEET_REVIEWER_ID", reviewer.user.id).stubEnv("FLEET_REVIEWER_TOTP", "B".repeat(32));
  for (const op of [admin, reviewer]) op.token = app.jwt.sign({
    sub: op.user.id, version: credentialVersion(op.user), factor: factorVersion(op.user.id),
  });
  const post = (path: string, payload: object, who = admin) =>
    app.inject({ url: path ? root + path : root.slice(0, -1), method: "POST", headers: bearer(who.token), payload });
  const relay = async () => (await app.inject({ url: "/api/fleet/support/relay", headers: bearer(token) })).json();
  const access = id + "/access", reason = "Ticket 876";
  const ssh = { action: "grant", username: admin.user.username, port: 22, minutes: 15, key: key(), reason };
  const grant = { ...ssh, username: tech.user.username, port: 443, key: key() };
  const request = { hotels: [id], unitId: next };
  const read = () => db.fleetHotel.findUniqueOrThrow({ where: { id } });
  try {
    await db.fleetUnit.createMany({ data: [old, next].map((uid) => ({ id: uid, name: uid, kind: "BRAND" as const })) });
    for (const hotel of [id, neighbor]) {
      expect((await post("", { id: hotel, name: hotel, unitId: old })).statusCode).toBe(201);
    }
    await store.update(tech.user.id, { fleetUnits: [next] });
    await store.update(viewer.user.id, { fleetBrands: [next] });
    await store.update(staff.user.id, { fleetHotels: [id] });
    expect((await post(access, { action: "enroll", key: key(), reason })).statusCode).toBe(200);
    expect((await post(access, grant)).statusCode).toBe(409);
    await store.update(tech.user.id, { fleetUnits: [old] });
    expect((await post(access, grant)).statusCode).toBe(200);
    expect((await relay()).grants).toHaveLength(1);
    expect((await post(access, ssh, reviewer)).json().reviewed).toBe(true);
    const preview = async () => (await post(move, { ...request, review: "preview" }, reviewer)).json();
    const first = await preview();
    expect(first).toMatchObject({ affected: 1, grants: 1, mode: "review" });
    expect(first.accounts).toEqual(expect.arrayContaining([
      expect.objectContaining({ username: tech.user.username, lose: 1 }),
      expect.objectContaining({ username: viewer.user.username, gain: 1 }),
      expect.objectContaining({ username: staff.user.username, retained: 1 }),
    ]));
    expect(JSON.stringify(first)).not.toContain(grant.key);
    expect((await post(move, { ...request, review: "preview" }, tech)).statusCode).toBe(403);
    expect((await post(move, request)).statusCode).toBe(409);
    expect((await post(id + "/brand", { brand: next })).statusCode).toBe(409);
    expect((await post(move, { ...request, hotels: [id, randomUUID()], review: "preview" })).statusCode).toBe(409);
    expect((await post(move, { ...request, review: first.fingerprint })).statusCode).toBe(409);
    expect((await post(move, { ...request, review: first.fingerprint }, other)).statusCode).toBe(409);
    expect((await post(move, { ...request, review: first.fingerprint }, reviewer)).json().reviewed).toBe(true);
    expect((await read()).accessRevision).toBe(0);
    expect((await relay()).grants).toHaveLength(1);
    await store.update(viewer.user.id, { fleetBrands: [old] });
    expect((await post(move, { ...request, review: first.fingerprint })).statusCode).toBe(409);
    const approved = { ...request, review: (await preview()).fingerprint };
    expect((await post(move, approved)).statusCode).toBe(409);
    expect((await post(move, approved, reviewer)).json().reviewed).toBe(true);
    const future = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301000);
    try {
      expect((await post(move, approved)).statusCode).toBe(409);
      expect((await read()).accessRevision).toBe(0);
    } finally { future.mockRestore(); }
    expect((await post(move, approved, reviewer)).json().reviewed).toBe(true);
    const results = await Promise.all([post(move, approved), post(move, approved)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await read()).toMatchObject({ unitId: next, accessRevision: 1 });
    expect((await relay()).grants).toHaveLength(0);
    expect((await relay()).sites).toHaveLength(1);
    const peer = await db.supportPeer.findUniqueOrThrow({ where: { key: grant.key } });
    expect(peer.revoked).toBe(true);
    expect(peer.addressSlot).not.toBeNull();
    const audit = await db.auditEvent.findFirstOrThrow({ where: { route: "/fleet/access/boundary", target: { contains: id } } });
    expect(audit.username).toBe(admin.user.username);
    expect(JSON.parse(audit.target!)).toMatchObject({ site: id, cause: "placement", ended: [peer.serial], reviewId: approved.review.slice(0, 16) });
    expect(audit.target).not.toContain(grant.key);
    request.unitId = old;
    const back = { ...request, review: (await preview()).fingerprint };
    expect((await post(move, back, reviewer)).json().reviewed).toBe(true);
    expect((await post(move, back)).statusCode).toBe(200);
    expect((await read()).accessRevision).toBe(2);
    expect((await relay()).grants).toHaveLength(0);
    expect((await post(access, ssh)).statusCode).toBe(409);
    expect((await post(access, { ...grant, key: key() })).statusCode).toBe(200);
    const edit = "portfolio/units/" + old, rename = { name: "New " + old };
    expect((await post(edit, rename)).statusCode).toBe(409);
    const impact = (await post(edit, { ...rename, review: "preview" })).json();
    expect(impact).toMatchObject({ affected: 2, grants: 1, mode: "ready" });
    const change = { ...rename, review: impact.fingerprint };
    expect((await post(edit, change, reviewer)).json().reviewed).toBe(true);
    expect((await post(edit, change)).statusCode).toBe(200);
    expect((await relay()).grants).toHaveLength(0);
    expect((await post(access, { ...grant, key: key() })).statusCode).toBe(200);
    expect((await post(id + "/rotate", {})).statusCode).toBe(200);
    expect((await relay()).grants).toHaveLength(0);
    expect((await read()).accessRevision).toBe(4);
  } finally {
    await db.auditEvent.deleteMany({ where: { OR: [old, next, id, neighbor].map((tag) => ({ target: { contains: tag } })) } });
    await db.supportPeer.deleteMany({ where: { hotelId: id } });
    await db.fleetHotel.deleteMany({ where: { id: { in: [id, neighbor] } } });
    await db.fleetUnit.deleteMany({ where: { id: { in: [old, next] } } });
    await app.close();
    await db.$disconnect();
  }
}, 30000);

it.skipIf(!url)("checks 500 hotels atomically and refuses incomplete configuration, stale selections and oversized batches", async () => {
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_scope_test");
  const db = new PrismaClient({ datasourceUrl: url });
  const { app, tokenFor, store } = await buildTestApp((a) => registerFleet(a, db));
  const admin = await tokenFor("ADMINISTRATOR");
  const from = randomUUID(), to = randomUUID();
  const hotels = Array.from({ length: 500 }, (_, i) => from + "-" + i);
  const payload = { hotels, unitId: to, review: "preview" };
  const post = (body: object) => app.inject({ url: root + move, method: "POST", headers: bearer(admin.token), payload: body });
  try {
    await db.fleetUnit.createMany({ data: [from, to].map((id) => ({ id, name: id, kind: "REGION" as const })) });
    await db.fleetHotel.createMany({ data: hotels.map((id) => ({ id, name: id, unitId: from, region: from, units: [from] })) });
    for (let i = 0; i < 100; i++) {
      const { user } = await tokenFor("VIEWER");
      await store.update(user.id, { fleetRegions: [i % 2 ? from : to] });
    }
    vi.stubEnv("FLEET_TRANSFER_REVIEW", "1");
    const locked = (await post(payload)).json();
    expect(locked.mode).toBe("unconfigured");
    expect((await post({ ...payload, review: locked.fingerprint })).statusCode).toBe(409);
    expect((await post({ ...payload, hotels: hotels.concat(randomUUID()) })).statusCode).toBe(400);
    expect((await post({ ...payload, hotels: [hotels[0], hotels[0]] })).statusCode).toBe(400);
    vi.stubEnv("FLEET_TRANSFER_REVIEW", "0");
    const preview = (await post(payload)).json();
    expect(preview.affected).toBe(500);
    expect(preview.accounts.filter((a: { gain: number }) => a.gain === 500)).toHaveLength(50);
    expect(preview.accounts.filter((a: { lose: number }) => a.lose === 500)).toHaveLength(50);
    expect((await post({ ...payload, hotels: hotels.slice(1), review: preview.fingerprint })).statusCode).toBe(409);
    expect(await db.fleetHotel.count({ where: { unitId: from } })).toBe(500);
    expect((await post({ ...payload, review: preview.fingerprint })).json()).toEqual({ moved: 500 });
    expect(await db.fleetHotel.count({ where: { unitId: to, accessRevision: 1 } })).toBe(500);
    expect(await db.auditEvent.count({ where: { route: "/fleet/access/boundary", target: { contains: preview.fingerprint.slice(0, 16) } } })).toBe(500);
  } finally {
    await db.auditEvent.deleteMany({ where: { target: { contains: from } } });
    await db.fleetHotel.deleteMany({ where: { id: { in: hotels } } });
    await db.fleetUnit.deleteMany({ where: { id: { in: [from, to] } } });
    await app.close();
    await db.$disconnect();
  }
}, 30000);
