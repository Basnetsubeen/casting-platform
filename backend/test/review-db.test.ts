import Fastify, { type FastifyInstance } from "fastify";
import sensible from "@fastify/sensible";
import jwt from "@fastify/jwt";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { credentialVersion } from "../src/auth.js";
import { registerCastCare } from "../src/cast-care.js";
import { channelScope } from "../src/fleet/editions.js";
import { registerChannelCare, sendersOf } from "../src/iptv/care.js";
import { hashPassword } from "../src/passwords.js";
import { registerReview, securityReview } from "../src/review.js";
import { SignIns } from "../src/sign-ins.js";
import { registerUserRoutes } from "../src/user-routes.js";
import { PasskeysChangedError, PrismaUserStore, type UserRecord } from "../src/users.js";

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL, MIN = 60_000, PASS = "a long enough password 1";
const requestId = "f5726d2f-94b9-4091-bd91-cfed5ea1fddd";
const MAC = "02:00:00:00:00:50", NEW = "02:00:00:00:00:77";

describe.skipIf(!url)("review on PostgreSQL", () => {
  const db = new PrismaClient({ datasourceUrl: url });
  let app: FastifyInstance, now: number, review: ReturnType<typeof registerReview>, care: ReturnType<typeof registerCastCare>, tv: ReturnType<typeof registerChannelCare>;
  let boss: UserRecord, second: UserRecord, tech: UserRecord, desk: UserRecord;
  let engine: { status: number; isolated: object[]; waiting: object[] }, asked: [string, string, unknown][], restarts: string[], works: boolean, guest: boolean, attacks: string[];
  const picture = new Map<string, "healthy" | "unhealthy" | "unchecked">(), senders = new Map<string, string[]>();
  let networkHold: string | null, frozenAt: number | undefined;
  let probe: { stale: boolean; found: boolean | null };
  const as = (u: UserRecord) => ({ authorization: "Bearer " + app.jwt.sign({ sub: u.id, username: u.username, role: u.role, version: credentialVersion(u) }) });
  const list = async (u = boss) => (await app.inject({ url: "/api/ops/review", headers: as(u) })).json();
  const decide = (source: string, id: string, choice: string, u = boss, note = "") => app.inject({ method: "POST", url: "/api/ops/review/" + source, headers: as(u), payload: { id, choice, note } });
  const clean = async () => {
    await db.siteConfig.deleteMany({ where: { id: { in: ["sign-in-review", "cast-care", "iptv-care"] } } });
    await db.room.deleteMany({ where: { roomNumber: { startsWith: "RV" } } });
    await db.iptvChannel.deleteMany({ where: { name: { startsWith: "RV " } } });
    await db.user.deleteMany({ where: { username: { startsWith: "rv-" } } });
  };
  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    await clean();
    app = Fastify(); app.register(sensible); app.register(jwt, { secret: "test-secret" });
    const store = new PrismaUserStore(db); app.decorate("users", store);
    const mine = async () => (await store.list()).filter((u) => u.username.startsWith("rv-")), signIns = new SignIns(db, mine, () => now);
    registerUserRoutes(app, { signIns }); signIns.register(app);
    care = registerCastCare(app, db, { networkHold:async()=>networkHold, restart: async (id) => { restarts.push(id); }, test: async () => ({ ok: works, step: works ? null : "play" }), empty: async () => !guest }, () => now);
    tv = registerChannelCare(app, db, { probeStale: () => probe.stale, interfaceFound: () => probe.found, senders: (s) => senders.get(s) ?? [],
      view: (c) => ({ primary: { status: picture.get(c.source) ?? "unchecked", checkedAt: new Date(frozenAt ?? now).toISOString() }, backup: c.backupSource ? { status: picture.get(c.backupSource) ?? "unchecked", checkedAt: new Date(frozenAt ?? now).toISOString() } : null, preferred: "primary" }) } as never, async (ip) => { attacks.push(ip); }, () => now);
    review = registerReview(app, [securityReview(async (path, method = "GET", body) => {
      asked.push([method, path, body]);
      if (path === "/events") return { status: 200, body: { threats: [{ title: "ET MALWARE T", last: now, count: 3, outgoing: true, device: { mac: MAC } }] } };
      if (path === "/status") return { status: engine.status, body: { networks: [{ id: "port5", name: "Office", mayOpen: true }], isolated: engine.isolated, waiting: engine.waiting, decided: [] } };
      return path.includes("gone") ? { status: 404, body: { message: "no" } } : { status: 200, body: {} };
    }, async () => new Map([[MAC, "Reception PC"]]), () => now), signIns.review(), care.review, tv.review]);
    await app.ready();
  });
  beforeEach(async () => {
    await clean();
    networkHold=null; frozenAt=undefined;
    now = Date.now(); engine = { status: 200, isolated: [], waiting: [] }; asked = []; restarts = []; works = true; guest = false; attacks = []; probe = { stale: false, found: true }; picture.clear(); senders.clear();
    const passwordHash = await hashPassword(PASS), make = (username: string, role: string) => app.users.create({ username, displayName: username, passwordHash, role } as never);
    [boss, second, tech, desk] = [await make("rv-boss", "ADMINISTRATOR"), await make("rv-second", "ADMINISTRATOR"), await make("rv-tech", "IT_TECHNICIAN"), await make("rv-desk", "FRONT_DESK")];
  });
  afterAll(async () => { await clean(); await app?.close(); await db.$disconnect(); });

  describe("devices", () => {
    beforeEach(() => {
      engine.isolated = [{ mac: MAC, ip: "10.10.40.50", until: null, by: "automatic", reason: "ET MALWARE T", at: now - 5000, network: "port5", signal: "malware" }];
      engine.waiting = [{ id:requestId, mac: NEW, network: "port5", ip: null, at: now - 1000, last: now }];
    });
    it("shows what was cut off, why, and what to do, only to people who run the network", async () => {
      const { items, missing } = await list(tech);
      expect(missing).toEqual([]);
      expect(items).toMatchObject([{ id: "hold/" + MAC, source: "security", product: "security", title: "ET MALWARE T" }, { id: "new/" + NEW + "/" + requestId, product: "gateway" }]);
      expect(items[0].facts).toContainEqual({ label: "Device", value: "Reception PC" });
      expect(items[0].facts).toContainEqual({ label: "What it did", value: "ET MALWARE T (3 times)" });
      expect((await list(desk)).items).toEqual([]);
      expect((await decide("security", "hold/" + MAC, "release", desk)).statusCode).toBe(403);
      expect((await app.inject("/api/ops/review")).statusCode).toBe(401);
    });
    it("passes a decision on with the name of whoever made it", async () => {
      expect((await decide("security", "hold/" + MAC, "release", tech, "Cleaned")).statusCode).toBe(204);
      expect(asked.at(-1)).toEqual(["POST", "/holds/" + encodeURIComponent(MAC), { decision: "release", by: "rv-tech", note: "Cleaned" }]);
      expect((await decide("security", "new/" + NEW, "admit", tech)).statusCode).toBe(400);
      for (const choice of ["admit","temporary","refuse"]) {
        const id = "new/" + NEW + "/" + requestId;
        expect((await decide("security", id, choice, desk)).statusCode).toBe(403);
        expect((await decide("security", id, choice, tech)).statusCode).toBe(204);
        expect(asked.at(-1)).toEqual(["POST", "/waiting/" + encodeURIComponent(NEW), { id:requestId, decision:choice, by:"rv-tech", note:"" }]);
      }
      expect((await decide("security", "new/" + NEW, "release", tech)).statusCode).toBe(400);
      expect((await decide("security", "hold/" + MAC + "/../../rules/update", "release", tech)).statusCode).toBe(400);
      expect((await decide("security", "hold/gone", "release", tech)).statusCode).toBe(409);
      expect((await decide("nothing", "x", "release", tech)).statusCode).toBe(404);
    });
    it("raises an alert without naming the device, and never reads silence as nothing", async () => {
      const { conditions } = await review.check();
      expect(conditions).toMatchObject([{ severity: "critical", page: "review" }, { severity: "warning" }]);
      expect(JSON.stringify(conditions)).not.toMatch(/02:00|10\.10|Reception|MALWARE/);
      engine.status = 500;
      expect(await review.check()).toMatchObject({ conditions: [], skipped: ["review:security:"] });
      expect((await list(tech)).missing).toEqual(["Security"]);
    });
  });

  it("saves passkeys only while nobody else changed them", async () => {
    const store = new PrismaUserStore(db), key = { id: "a", key: "k", origin: "https://hub.example.test", name: "Phone", counter: 0, addedAt: "2026-12-25T00:00:00.000Z", usedAt: null };
    const one = await store.update(boss.id, { passkeys: [key] }, []);
    expect((await store.update(boss.id, { passkeys: [{ ...key, counter: 1 }] }, one.passkeys)).passkeys[0].counter).toBe(1);
    await expect(store.update(boss.id, { passkeys: [key] }, one.passkeys)).rejects.toThrow(PasskeysChangedError);
    await store.update(boss.id, { passkeys: [] });
  });

  describe("staff sign-ins", () => {
    const key = () => randomBytes(32).toString("base64url");
    const login = (username: string, browser?: string, password = PASS) => app.inject({ method: "POST", url: "/api/auth/login", headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537" }, payload: { username, password, ...(browser && { browser }) } });
    const ask = (ticket: string) => app.inject({ method: "POST", url: "/api/auth/waiting", payload: { ticket } });
    const on = () => app.inject({ method: "PUT", url: "/api/auth/browsers", headers: as(boss), payload: { on: true } });
    it("remembers browsers from the start, so turning it on stops nobody who already works here", async () => {
      const mine = key();
      expect((await login("rv-tech", mine)).statusCode).toBe(200);
      expect((await on()).statusCode).toBe(200);
      expect((await login("rv-tech", mine)).statusCode).toBe(200);
    });
    it("holds a stolen password until a second person answers", async () => {
      await on();
      const r = await login("rv-boss", key());
      expect(r.statusCode).toBe(202);
      const { ticket } = r.json().waiting;
      expect(r.json().token).toBeUndefined();
      // The ticket opens nothing, and neither does the thief's other session on the same account.
      expect((await app.inject({ url: "/api/auth/me", headers: { authorization: "Bearer " + ticket } })).statusCode).toBe(401);
      expect((await ask(ticket)).statusCode).toBe(202);
      const [item] = (await list(second)).items;
      expect(item).toMatchObject({ product: "staff", title: "rv-boss signs in from a new browser" });
      expect(item.facts).toContainEqual({ label: "Browser", value: "Chrome on Windows" });
      expect((await decide("staff", item.id, "approve", boss)).statusCode).toBe(403);
      expect((await decide("staff", item.id, "approve", tech)).statusCode).toBe(403);
      expect((await decide("staff", item.id, "refuse", second, "Not them")).statusCode).toBe(204);
      expect((await ask(ticket)).statusCode).toBe(403);
      expect((await decide("staff", item.id, "approve", second)).statusCode).toBe(409);
      expect((await list(second)).past[0]).toMatchObject({ by: "rv-second", decision: "Refused", note: "Not them" });
    });
    it("signs them in once a colleague agrees, and not after the password changed", async () => {
      await on();
      const mine = key(), first = (await login("rv-desk", mine)).json().waiting.ticket;
      await decide("staff", (await list()).items[0].id, "approve");
      expect((await ask(first)).json()).toMatchObject({ token: expect.any(String), user: { username: "rv-desk" } });
      expect((await login("rv-desk", mine)).statusCode).toBe(200);
      const late = (await login("rv-tech", key())).json().waiting.ticket;
      await decide("staff", (await list()).items[0].id, "approve");
      await app.users.update(tech.id, { passwordHash: await hashPassword(PASS + "2") });
      expect((await ask(late)).statusCode).toBe(401);
    });
    it("ends after half an hour, and can't be used to flood the list", async () => {
      await on();
      const { ticket } = (await login("rv-tech", key())).json().waiting;
      for (let i = 0; i < 6; i++) await login("rv-tech", key());
      expect((await list()).items).toHaveLength(3);
      expect((await login("rv-tech")).statusCode).toBe(403);
      now += 31 * MIN;
      expect((await list()).items).toEqual([]);
      expect((await ask(ticket)).statusCode).toBe(403);
    });
    it("never locks out the only administrator", async () => {
      await on();
      await app.users.update(second.id, { active: false });
      expect((await login("rv-boss", key())).statusCode).toBe(200);
      expect((await login("rv-tech", key())).statusCode).toBe(202);
      await app.inject({ method: "PUT", url: "/api/auth/browsers", headers: as(boss), payload: { on: false } });
      expect((await on()).statusCode).toBe(409);
    });
  });

  describe("casting", () => {
    const bad = { ok: false, step: "play" }, on = () => app.inject({ method: "PUT", url: "/api/ops/cast-care", headers: as(tech), payload: { on: true } });
    beforeEach(async () => { for (const n of [1, 2, 3, 4, 5]) await db.room.create({ data: { roomNumber: "RV" + n, chromecastIp: "", pairingCode: "91" + n + "0", pairingCodeUntil: new Date() } }); });
    it("does nothing until the hotel turns it on", async () => { await care.heard("d1", "RV1", bad); expect(restarts).toEqual([]); expect((await list(tech)).items).toEqual([]); });
    it("restarts, waits, tests again, and tells nobody when that repaired it", async () => {
      await on(); await care.heard("d1", "RV1", bad);
      expect(restarts).toEqual(["d1"]);
      now += 3 * MIN; await care.round(); now += 2 * MIN; await care.round();
      expect(await list(tech)).toMatchObject({ items: [], past: [{ product: "casting", decision: "Repaired by a restart" }] });
      expect(await review.mended(now - 60 * MIN, now + 1)).toEqual({ mendedCasting: 1, mendedTv: 0, mendedNetwork: 0 });
      expect(await review.mended(now + 1, now + MIN)).toMatchObject({ mendedCasting: 0 });
    });
    it("calls staff when a restart doesn't help, and doesn't restart again and again", async () => {
      works = false; await on(); await care.heard("d1", "RV1", bad); now += 5 * MIN; await care.round();
      expect((await list(tech)).items).toMatchObject([{ id: "d1", source: "casting", title: "Casting does not work in room RV1" }]);
      expect(await db.roomRequest.count({ where: { room: { roomNumber: "RV1" }, source: "automation" } })).toBe(1);
      await care.heard("d1", "RV1", bad); expect(restarts).toHaveLength(1);
      expect((await decide("casting", "d1", "retest", tech)).statusCode).toBe(409);
      works = true;
      expect((await decide("casting", "d1", "retest", tech)).statusCode).toBe(204);
      expect((await list(tech)).items).toEqual([]);
    });
    it("holds network failures without crediting a restart, and remembers the hotel budget after repair",async()=>{
      await on(); networkHold="All WAN links down";
      await care.heard("d1","RV1",bad);
      expect(restarts).toEqual([]);
      expect((await list(tech)).items[0].detail).toContain("WAN");
      networkHold=null;
      await care.heard("d1","RV1",{ok:true,step:null});
      expect((await list(tech)).past[0].decision).toBe("Works again");
      for(const n of [1,2,3])await care.heard("d"+n,"RV"+n,bad);
      now+=5*MIN;await care.round();
      await care.heard("d4","RV4",bad);
      expect(restarts).toEqual(["d1","d2","d3"]);
      expect((await list(tech)).items[0].detail).toContain("ten minutes");
      now+=6*MIN;await care.heard("d5","RV5",bad);
      expect(restarts.at(-1)).toBe("d5");
    });
    it("keeps the receiver cooldown after an operator closes a case", async()=>{
      await on(); works=false;
      await care.heard("d1","RV1",bad);
      now+=5*MIN; await care.round();
      expect((await decide("casting","d1","done",tech)).statusCode).toBe(204);
      await care.heard("d1","RV1",bad);
      expect(restarts).toEqual(["d1"]);
    });
    it("leaves a room with a guest alone, and doesn't restart the whole hotel", async () => {
      await on(); guest = true; await care.heard("d1", "RV1", bad);
      expect(restarts).toEqual([]);
      guest = false; await Promise.all([2, 3, 4, 5].map((n) => care.heard("d" + n, "RV" + n, bad)));
      expect(restarts).toHaveLength(3);
      expect((await list(tech)).items.map((i: { facts: { value: string }[] }) => i.facts[0].value)).toEqual(["RV1", "RV5"]);
    });
  });

  describe("TV channels", () => {
    const src = (n: number) => `udp://239.77.0.${n}:5000`;
    let ids: string[];
    const put = (payload: object) => app.inject({ method: "PUT", url: "/api/admin/iptv/care", headers: as(boss), payload });
    const pass = async (minutes: number) => { for (let i = 0; i <= minutes; i++) { await tv.round(); now += MIN; } };
    const offered = async () => (await db.iptvChannel.findMany({ where: { name: { startsWith: "RV " }, isActive: true, ...(await channelScope(db, {})) }, orderBy: { number: "asc" } })).map((c) => c.id);
    beforeEach(async () => {
      ids = [];
      for (let n = 1; n <= 6; n++) { ids.push((await db.iptvChannel.create({ data: { number: 9000 + n, name: "RV " + n, kind: "TV", isActive: true, source: src(n), ...(n === 2 && { backupSource: src(20) }) } })).id); picture.set(src(n), "healthy"); }
      picture.set(src(20), "healthy");
    });
    it("takes a dead channel off the guest list and brings it back by itself", async () => {
      await put({ on: true, guard: false }); picture.set(src(1), "unhealthy"); picture.set(src(2), "unhealthy");
      await pass(5); expect(await offered()).toEqual(ids);
      await pass(6); expect(await offered()).toEqual(ids.slice(1));
      expect((await list()).items).toMatchObject([{ source: "iptv", title: "9001 RV 1 is off the guest list" }]);
      picture.set(src(1), "healthy"); await pass(6);
      expect(await offered()).toEqual(ids);
      expect((await list()).past[0].decision).toMatch(/Back/);
    });
    it("requires fresh, distinct evidence for both hiding and restoration",async()=>{
      await put({on:true,guard:false});
      frozenAt=now;picture.set(src(1),"unhealthy");await pass(11);
      expect(await offered()).toEqual(ids);
      frozenAt=undefined;await pass(11);expect(await offered()).toEqual(ids.slice(1));
      frozenAt=now;picture.set(src(1),"healthy");await pass(6);
      expect(await offered()).toEqual(ids.slice(1));
      frozenAt=undefined;await pass(6);expect(await offered()).toEqual(ids);
    });
    it("preserves the last radio station when the TV channels are fine",async()=>{
      await db.iptvChannel.update({where:{id:ids[0]},data:{kind:"RADIO"}});
      await put({on:true,guard:false});
      picture.set(src(1),"unhealthy");
      await pass(11);
      expect(await offered()).toEqual(ids);
      expect((await app.inject({url:"/api/admin/iptv/care",headers:as(boss)})).json().held).toBe(true);
    });
    it("never empties the TVs when the headend, the probe or the network is the fault", async () => {
      await put({ on: true, guard: false }); for (let n = 1; n <= 6; n++) picture.set(src(n), "unhealthy"); picture.set(src(20), "unhealthy");
      await pass(15); expect(await offered()).toEqual(ids);
      expect((await app.inject({ url: "/api/admin/iptv/care", headers: as(boss) })).json()).toMatchObject({ on: true, held: true, hidden: [] });
      picture.clear(); for (let n = 2; n <= 6; n++) picture.set(src(n), "healthy"); picture.set(src(1), "unhealthy");
      probe.found = false; await pass(15); probe = { stale: true, found: true }; await pass(15);
      expect(await offered()).toEqual(ids);
    });
    it("shows a channel again when staff want that", async () => {
      await put({ on: true, guard: false }); picture.set(src(1), "unhealthy"); await pass(11);
      expect((await decide("iptv", "dark/" + ids[0] + "/x", "show")).statusCode).toBe(400);
      expect((await decide("iptv", `sender/${ids[0]}/other`, "accept")).statusCode).toBe(400);
      expect((await decide("iptv", "dark/" + ids[0], "show")).statusCode).toBe(204);
      await pass(15); expect(await offered()).toEqual(ids);
    });
    it("plays only the sender it knows, and reports another one", async () => {
      senders.set(src(1), ["10.0.5.2"]); await put({ on: false, guard: true }); await tv.round();
      expect((await sendersOf(db))(src(1))).toEqual(["10.0.5.2"]);
      senders.set(src(1), ["10.0.5.2", "10.0.5.66"]); await tv.round();
      const [item] = (await list()).items;
      expect(item).toMatchObject({ level: "critical", id: `sender/${ids[0]}/main` });
      expect((await sendersOf(db))(src(1))).toEqual(["10.0.5.2"]);
      expect((await decide("iptv", item.id, "block")).statusCode).toBe(204);
      expect(attacks).toEqual(["10.0.5.66"]);
      await tv.round(); expect((await list()).items).toEqual([]); expect(attacks).toHaveLength(2);
      senders.set(src(1), ["10.0.5.3"]); await tv.round();
      await decide("iptv", item.id, "accept");
      expect((await sendersOf(db))(src(1))).toEqual(["10.0.5.2", "10.0.5.3"]);
      await put({ on: false, guard: false }); expect((await sendersOf(db))(src(1))).toEqual([]);
    });
  });
});
