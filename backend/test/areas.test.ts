import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { areaFor, passwordNow, type AreaInput } from "../src/areas.js";
import { registerAreaRoutes } from "../src/area-routes.js";
import { ChargePoster } from "../src/charges.js";
import type { ChargeResult } from "../src/pms/client.js";
import { registerPortalRoutes } from "../src/portal-routes.js";
import * as networks from "../src/portal-networks.js";
import { adoptDesigns } from "../src/portal-networks.js";
import type { WifiReconciler } from "../src/wifi-reconcile.js";
import { registerWifiRoutes } from "../src/wifi-routes.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import { bearer, buildTestApp } from "./helpers.js";

const ROOMS = "10.10.20.37", LOBBY = "10.10.30.8", ELSEWHERE = "10.10.40.4";
const mac = (ip: string) => "aa:bb:cc:dd:ee:" + ip.split(".")[3].padStart(2, "0");
const plan = (name: string, priceCents = 0, over = {}) => store.createPlan({ name, downKbps: 5000, upKbps: 1000, maxDevices: 2, durationMinutes: 1440, priceCents, ...over });
const area = (over: Partial<AreaInput> = {}): AreaInput => ({ name: "Guest rooms", kind: "ROOMS", bindings: [{ subnet: "10.10.20.0/24" }], portalId: null, methods: ["room"], freePlanId: null, roomPlanIds: [], vip: [], rememberDays: 0, landingUrl: null, password: null, ...over });
let app: FastifyInstance, store: MemoryWifiStore, it_: Record<string, string>, desk: Record<string, string>, adapter: string;

beforeEach(async () => {
  store = new MemoryWifiStore();
  adapter = "fias";
  const built = await buildTestApp((a) => {
    a.decorate("wifi", store);
    a.decorate("portal", { lookup: async (ip: string) => mac(ip) } as never);
    a.decorate("reconciler", { kick: () => undefined } as unknown as WifiReconciler);
    a.decorate("pmsStore", { settings: async () => ({ adapter }) } as never);
    registerPortalRoutes(a, { siteConfig: { findUnique: async () => null } } as unknown as PrismaClient);
    registerWifiRoutes(a);
    registerAreaRoutes(a);
  });
  app = built.app;
  it_ = bearer((await built.tokenFor("IT_TECHNICIAN")).token);
  desk = bearer((await built.tokenFor("FRONT_DESK")).token);
  store.rooms.set("1204", { isActive: true, guestName: "Ms Ada Lovelace", lastName: "Lovelace", vip: null, reservationId: "R77" });
});
const signin = (payload: object, ip = ROOMS) => app.inject({ method: "POST", url: "/api/portal/signin", payload, remoteAddress: ip });
const config = async (ip: string) => (await app.inject({ url: "/api/portal/config", remoteAddress: ip })).json();
const call = (method: "POST" | "PUT" | "DELETE" | "GET", url: string, payload?: object, headers = it_) => app.inject({ method, url, headers, payload });
const room = (over = {}) => signin({ method: "room", room: "1204", surname: "Lovelace", ...over });
const add = async (over: Partial<AreaInput> = {}) => store.createArea({ ...area(over), secret: "s3cret" });

it("moves a network only for an authorized fresh request and rejects an invalid destination", async () => {
  const source = await add({ methods: ["code"], bindings: [{ network: "port2", subnet: "10.10.20.0/24" }] });
  const destination = await add({ name: "Lobby", methods: ["code"], bindings: [] });
  const invalid = await add({ name: "No plans", methods: ["room"], bindings: [] });
  const path = "/api/wifi/areas/reassign";
  const move = { from: source.id, to: destination.id, network: "port2" };
  const read = vi.spyOn(networks, "readGuestNetworks").mockResolvedValue([{
    id: "port2", name: "Guest", subnet: "10.10.20.0/24", internet: true,
    pool: null, signIn: true, dhcp: true, nat: true, off: false, preAuthSites: [],
  }]);
  try {
    expect((await call("POST", path, move, desk)).statusCode).toBe(403);
    expect((await call("POST", path, { ...move, to: invalid.id })).statusCode).toBe(400);
    expect((await store.areas()).find(a => a.id === source.id)?.bindings).toHaveLength(1);
    expect((await call("POST", path, move)).statusCode).toBe(200);
    expect((await call("POST", path, move)).statusCode).toBe(409);
    expect((await store.areas()).find(a => a.id === source.id)?.bindings).toEqual([]);
    expect((await store.areas()).find(a => a.id === destination.id)?.bindings).toEqual(source.bindings);
  } finally { read.mockRestore(); }
});

describe("which area a guest is in", () => {
  it("is decided by their address, and the narrowest range wins", () => {
    const rows = [{ id: 1, bindings: [{ subnet: "10.0.0.0/8" }] }, { id: 2, bindings: [{ subnet: "10.10.20.128/25" }, { subnet: "10.9.0.0/16" }] }];
    expect(["10.10.20.200", "::ffff:10.10.20.5", "10.9.1.1", "192.0.2.1", "nonsense"].map((ip) => areaFor(rows, ip)?.id)).toEqual([2, 1, 2, undefined, undefined]);
  });
  it("decides the page, the ways to sign in and the plans", async () => {
    await store.savePortalSettings({ headline: "The hotel", methodRoom: true, welcomeText: "Hello" });
    const free = await plan("Lobby free"), basic = await plan("Basic"), fast = await plan("Fast", 1500);
    const page = await store.createPortal({ name: "Lobby page", design: { headline: "Coffee?" } });
    await add({ name: "Lobby", bindings: [{ subnet: "10.10.30.0/24" }], methods: ["terms"], freePlanId: free.id, portalId: page.id, landingUrl: "https://bar.example/menu" });
    await add({ roomPlanIds: [basic.id, fast.id] });
    expect(await config(LOBBY)).toMatchObject({ headline: "Coffee?", welcomeText: "Hello", methodTerms: true, methodRoom: false, methodCode: false, freePlan: { name: "Lobby free" }, websiteUrl: "https://bar.example/menu" });
    expect(await config(ROOMS)).toMatchObject({ headline: "The hotel", methodTerms: false, methodRoom: true, plans: [{ name: "Basic", priceCents: 0 }, { name: "Fast", priceCents: 1500 }] });
    expect(await config(ELSEWHERE)).toMatchObject({ headline: "The hotel", methodTerms: true, methodCode: true });
  });
  it("refuses a way to sign in that the area doesn't offer, whatever the page sends", async () => {
    await plan("Free", 0, { isFreePlan: true });
    await add({ roomPlanIds: [(await plan("Basic")).id] });
    expect((await signin({ method: "terms" })).statusCode).toBe(403);
    expect((await signin({ method: "terms" }, ELSEWHERE)).statusCode).toBe(200);
  });
});

describe("codes", () => {
  it("work only in the areas they were made for", async () => {
    const p = await plan("Event");
    const lobby = await add({ name: "Lobby", bindings: [{ subnet: "10.10.30.0/24" }], methods: ["code"] });
    await add({ methods: ["code"] });
    const made = await call("POST", "/api/wifi/codes", { kind: "SHARED", planId: p.id, text: "acme 2027", areaIds: [lobby.id], validUntil: new Date(Date.now() + 86_400_000), maxDevices: 80 }, desk);
    expect(made.json()[0]).toMatchObject({ code: "ACME2027", areaIds: [lobby.id] });
    expect((await signin({ method: "code", code: "acme2027" })).json().message).toMatch(/this part of the hotel/);
    expect((await signin({ method: "code", code: "acme2027" }, LOBBY)).statusCode).toBe(200);
    expect((await store.activeSessions())[0].areaId).toBe(lobby.id);
    expect((await call("POST", "/api/wifi/codes", { kind: "SHARED", planId: p.id, text: "ACME2027", validUntil: new Date(Date.now() + 1e6) }, desk)).statusCode).toBe(409);
    expect((await call("POST", "/api/wifi/codes", { kind: "GUEST", planId: p.id, areaIds: ["gone"] }, desk)).statusCode).toBe(400);
  });
});

describe("a password that changes by itself", () => {
  const monday = new Date(2026, 11, 21, 9), sunday = new Date(2026, 11, 27, 23, 59);
  it("stays the same for its period, then changes", () => {
    const of = (every: "day" | "week" | "month", at: Date) => passwordNow({ secret: "x", password: { every, planId: "p" } }, at)!;
    expect(of("week", monday).text).toBe(of("week", sunday).text);
    expect(of("week", sunday).until).toEqual(new Date(2026, 11, 28));
    expect(of("week", new Date(2026, 11, 28)).text).not.toBe(of("week", sunday).text);
    expect(of("day", monday).text).not.toBe(of("day", sunday).text);
    expect(of("month", monday).until).toEqual(new Date(2027, 0, 1));
    expect(of("day", monday).text).toMatch(/^[A-Z]+\d{4}$/);
    expect(passwordNow({ secret: "x", password: null }, monday)).toBeNull();
  });
  it("lets anyone in that area on, is shown to staff and never to guests", async () => {
    const p = await plan("Bar");
    await add({ name: "Bar", bindings: [{ subnet: "10.10.30.0/24" }], methods: ["code"], password: { every: "day", planId: p.id } });
    const [seen] = (await call("GET", "/api/wifi/areas", undefined, desk)).json();
    expect(seen).not.toHaveProperty("secret");
    expect(JSON.stringify(await config(LOBBY))).not.toContain(seen.passwordNow.text);
    expect((await signin({ method: "code", code: seen.passwordNow.text.toLowerCase() }, LOBBY)).statusCode).toBe(200);
    expect((await signin({ method: "code", code: seen.passwordNow.text })).statusCode).toBe(400);
    expect((await store.activeSessions())[0]).toMatchObject({ method: "TERMS", codeId: null });
    await call("POST", `/api/wifi/areas/${seen.id}/password`, {});
    expect((await signin({ method: "code", code: seen.passwordNow.text }, LOBBY)).statusCode).toBe(400);
  });
});

describe("plans on the room bill", () => {
  let fast: Awaited<ReturnType<typeof plan>>, basic: typeof fast;
  beforeEach(async () => {
    basic = await plan("Basic"); fast = await plan("Fast", 1500);
    await add({ roomPlanIds: [basic.id, fast.id] });
  });
  it("cost nothing until the guest agrees to the exact price", async () => {
    expect((await room()).json().message).toMatch(/Choose a plan/);
    const ask = await room({ planId: fast.id });
    expect([ask.statusCode, ask.json().priceCents]).toEqual([409, 1500]);
    expect((await room({ planId: fast.id, agreedCents: 100 })).statusCode).toBe(409);
    expect([store.chargeRows.length, store.codes.size, (await store.activeSessions()).length]).toEqual([0, 0, 0]);
    expect((await room({ planId: fast.id, agreedCents: 1500 })).statusCode).toBe(200);
    expect(store.chargeRows).toMatchObject([{ amountCents: 1500, currency: "USD", roomNumber: "1204", reservationId: "R77", areaName: "Guest rooms", state: "WAITING" }]);
  });
  it("are paid once per room, even when two devices buy at the same moment", async () => {
    const body = { method: "room", room: "1204", surname: "Lovelace", planId: fast.id, agreedCents: 1500 };
    const both = await Promise.all([signin(body), signin(body, "10.10.20.38")]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    expect([store.chargeRows.length, store.codes.size]).toEqual([1, 1]);
    // A device over the limit is refused, and nothing is charged for it.
    expect((await signin(body, "10.10.20.39")).statusCode).toBe(400);
    expect(store.chargeRows.length).toBe(1);
  });
  it("can't be bought with a wrong name, a plan from another area or one that is off", async () => {
    const other = await plan("Suite", 100);
    expect((await room({ surname: "Byron", planId: fast.id, agreedCents: 1500 })).statusCode).toBe(400);
    expect((await room({ planId: other.id, agreedCents: 100 })).statusCode).toBe(400);
    await store.updatePlan(fast.id, { active: false });
    expect((await room({ planId: fast.id, agreedCents: 1500 })).statusCode).toBe(400);
    expect(store.chargeRows).toEqual([]);
  });
  it("are free for the levels the hotel chose", async () => {
    const [a] = await store.areas();
    await store.updateArea(a.id, { vip: [{ level: "Gold", planId: fast.id }] });
    store.rooms.set("1204", { isActive: true, guestName: null, lastName: "Lovelace", vip: "GOLD" });
    expect((await room()).json()).toMatchObject({ planName: "Fast" });
    expect(store.chargeRows).toEqual([]);
  });
  it("cost less with a promotion, which counts its uses", async () => {
    const made = await call("POST", "/api/wifi/promos", { code: "spring", percentOff: 50, validUntil: new Date(Date.now() + 1e8), maxUses: 1, areaIds: [] });
    expect(made.statusCode).toBe(201);
    expect((await room({ planId: fast.id, promo: "SPRING" })).json().priceCents).toBe(750);
    expect((await room({ planId: fast.id, promo: "spring", agreedCents: 750 })).statusCode).toBe(200);
    expect(store.chargeRows).toMatchObject([{ amountCents: 750, promo: "SPRING" }]);
    store.rooms.set("1205", { isActive: true, guestName: null, lastName: "Byron" });
    const late = await signin({ method: "room", room: "1205", surname: "Byron", planId: fast.id, promo: "SPRING", agreedCents: 750 }, "10.10.20.40");
    expect([late.statusCode, store.chargeRows.length]).toEqual([400, 1]);
  });
  it("wait for the front desk when the hotel's system can't take charges", async () => {
    adapter = "manual";
    await room({ planId: fast.id, agreedCents: 1500 });
    const [c] = (await call("GET", "/api/wifi/charges", undefined, desk)).json();
    expect(c.state).toBe("MANUAL");
    expect((await call("POST", `/api/wifi/charges/${c.id}/done`, {}, desk)).json()).toMatchObject({ state: "POSTED" });
    expect((await call("POST", `/api/wifi/charges/${c.id}/cancel`, {}, desk)).statusCode).toBe(409);
  });
});

describe("sending charges to the hotel's system", () => {
  const start = async (answer: () => Promise<ChargeResult>) => {
    const c = await store.createCharge({ codeId: "c", planId: "p", planName: "Fast", areaId: null, areaName: "", roomNumber: "1204", reservationId: "R77", amountCents: 1500, currency: "USD", promo: null, state: "WAITING" });
    let sent = 0, now = new Date(c.createdAt.getTime() + 1000);
    const poster = new ChargePoster(store, { charge: async () => { sent++; return answer(); } }, { warn: () => undefined }, () => now);
    return { poster, sent: () => sent, later: (ms: number) => { now = new Date(now.getTime() + ms); }, state: () => store.chargeRows[0].state };
  };
  it("sends each one once", async () => {
    const t = await start(async () => ({ result: "posted" }));
    await Promise.all([t.poster.runOnce(), t.poster.runOnce()]);
    await t.poster.runOnce();
    expect([t.sent(), t.state()]).toEqual([1, "POSTED"]);
  });
  it("tries again only when it surely wasn't sent, less and less often, then hands it to staff", async () => {
    const t = await start(async () => ({ result: "unsent", message: "Not connected" }));
    await t.poster.runOnce(); await t.poster.runOnce();
    expect([t.sent(), t.state()]).toEqual([1, "WAITING"]);
    for (let i = 0; i < 60; i++) { t.later(3_600_000); await t.poster.runOnce(); }
    expect(t.state()).toBe("MANUAL");
    expect(t.sent()).toBeLessThan(40);
  });
  it("never sends again when the answer was lost, or the server stopped half way", async () => {
    const lost = await start(async () => { throw Error("socket closed"); });
    await lost.poster.runOnce(); lost.later(1e8); await lost.poster.runOnce();
    expect([lost.sent(), lost.state()]).toEqual([1, "UNSURE"]);
    store.chargeRows = [];
    const t = await start(async () => ({ result: "posted" }));
    store.chargeRows[0].state = "SENDING";
    await t.poster.runOnce();
    expect([t.sent(), t.state()]).toEqual([0, "UNSURE"]);
  });
  it("tells staff when the bill refused it", async () => {
    const t = await start(async () => ({ result: "refused", message: "No posting allowed" }));
    await t.poster.runOnce();
    expect(store.chargeRows[0]).toMatchObject({ state: "REFUSED", message: "No posting allowed" });
  });
});

it("a device that came back signs in by itself, for as long as the area allows", async () => {
  const free = await plan("Free", 0, { durationMinutes: 60 });
  const a = await add({ name: "Lobby", bindings: [{ subnet: "10.10.30.0/24" }], methods: ["terms"], freePlanId: free.id, rememberDays: 7 });
  const back = () => app.inject({ method: "POST", url: "/api/portal/return", remoteAddress: LOBBY });
  expect((await back()).json()).toEqual({ online: false });
  await signin({ method: "terms" }, LOBBY);
  const [s] = await store.activeSessions();
  await store.endSession(s.id, "DISCONNECTED", new Date());
  expect((await back()).json()).toEqual({ online: false }); // staff signed it out
  await signin({ method: "terms" }, LOBBY);
  const again = (await store.activeSessions())[0];
  await store.endSession(again.id, "EXPIRED", new Date());
  expect((await back()).json()).toMatchObject({ online: true, planName: "Free" });
  for (const v of store.sessions.values()) store.sessions.set(v.id, { ...v, endedAt: new Date(), endReason: "EXPIRED", startedAt: new Date(Date.now() - 8 * 86_400_000) });
  expect((await back()).json()).toEqual({ online: false });
  await store.updateArea(a.id, { rememberDays: 0 });
  expect((await back()).json()).toEqual({ online: false });
});

describe("staff", () => {
  it("can't save an area that would lock guests out, or take another area's network", async () => {
    const basic = await plan("Basic");
    const bad = async (over: Partial<AreaInput>) => (await call("POST", "/api/wifi/areas", area(over))).statusCode;
    expect(await bad({ methods: ["room"] })).toBe(400);
    expect(await bad({ methods: ["terms"] })).toBe(400);
    expect(await bad({ methods: [] })).toBe(400);
    expect(await bad({ methods: ["code"], portalId: "gone" })).toBe(400);
    expect(await bad({ methods: ["code"], landingUrl: "javascript:alert(1)" })).toBe(400);
    expect(await bad({ methods: ["code"], bindings: [{ subnet: "10.10.20.1/24" }] })).toBe(400);
    expect(await bad({ roomPlanIds: [basic.id] })).toBe(201);
    expect(await bad({ name: "Second", methods: ["code"] })).toBe(409);
    expect(await bad({ bindings: [], methods: ["code"] })).toBe(409); // same name
    expect((await app.inject({ method: "PATCH", url: "/api/wifi/plans/" + basic.id, headers: it_, payload: { active: false } })).json().message).toMatch(/Guest rooms/);
  });
  it("can save an area exactly as the console was given it", async () => {
    await add({ methods: ["code"] });
    const [{ id, passwordNow: _now, ...rest }] = (await call("GET", "/api/wifi/areas")).json();
    expect((await call("PUT", "/api/wifi/areas/" + id, { ...rest, rememberDays: 0 })).json()).toMatchObject({ id });
  });
  it("need the right permission", async () => {
    expect((await call("POST", "/api/wifi/areas", area(), desk)).statusCode).toBe(403);
    expect((await call("POST", "/api/wifi/portals", { name: "X", design: {} }, desk)).statusCode).toBe(403);
    expect((await app.inject({ url: "/api/wifi/charges" })).statusCode).toBe(401);
  });
  it("can design several pages, and one in use can't be deleted by accident", async () => {
    const p = (await call("POST", "/api/wifi/portals", { name: "Events", design: { headline: "Hi", blocks: [{ title: "Spa", text: "", url: "https://spa.example", imageAssetId: null }], translations: { fr: { headline: "Bonjour" } } } })).json();
    expect((await call("POST", "/api/wifi/portals", { name: "Events", design: {} })).statusCode).toBe(409);
    expect((await call("POST", "/api/wifi/portals", { name: "Bad", design: { translations: { fr: { hotelName: "x" } } } })).statusCode).toBe(400);
    expect((await call("POST", "/api/wifi/portals", { name: "Bad", design: { blocks: [{ title: "x", text: "", url: "http://plain.example", imageAssetId: null }] } })).statusCode).toBe(400);
    const a = await add({ portalId: p.id, methods: ["code"] });
    expect((await call("DELETE", "/api/wifi/portals/" + p.id)).statusCode).toBe(409);
    await call("DELETE", "/api/wifi/areas/" + a.id);
    expect((await call("DELETE", "/api/wifi/portals/" + p.id)).statusCode).toBe(204);
  });
  it("see sign-ins and money for each area", async () => {
    const fast = await plan("Fast", 1500), a = await add({ roomPlanIds: [fast.id] });
    await room({ planId: fast.id, agreedCents: 1500 });
    const cancelled = await store.createCharge({ codeId: "z", planId: fast.id, planName: "Fast", areaId: a.id, areaName: "", roomNumber: "1", reservationId: null, amountCents: 900, currency: "USD", promo: null, state: "CANCELLED" });
    expect(cancelled.number).toBe(2);
    expect((await call("GET", "/api/wifi/areas/report?days=7", undefined, desk)).json()).toMatchObject({ currency: "USD", areas: [{ id: a.id, online: 1, signIns: 1, devices: 1, purchases: 1, cents: 1500 }], plans: [{ name: "Fast", signIns: 1, cents: 1500 }] });
  });
});

it("pages made for one network before areas existed become areas, once", async () => {
  const basic = await plan("Basic");
  store.portal = { methodRoom: true, roomPlanId: basic.id, methodCode: true, networkDesigns: [{ network: "vlan120", subnet: "10.20.0.0/24", access: "room", headline: "Conference", welcomeText: "", networkName: "Conf", brandColor: "#442233", theme: "dark", layout: "card" }] } as never;
  await adoptDesigns(store);
  await adoptDesigns(store);
  expect(await store.areas()).toMatchObject([{ name: "Conf", bindings: [{ network: "vlan120", subnet: "10.20.0.0/24" }], methods: ["room"], roomPlanIds: [basic.id] }]);
  expect(await store.portals()).toMatchObject([{ name: "Conf", design: { headline: "Conference", theme: "dark" } }]);
});

describe("hotels sharing one gateway", () => {
  it("picks the hotel's portal and rejects unrestricted and neighbouring codes", async () => {
    const hotels = [["North",ROOMS],["Lobby House",LOBBY],["Elsewhere",ELSEWHERE]];
    const ids: string[] = [];
    for (const [name,ip] of hotels) {
      const page = await store.createPortal({name,design:{headline:name}});
      const saved = await call("POST","/api/wifi/areas",area({name,kind:"PROPERTY", portalId:page.id,
        methods:["code"],bindings:[{subnet:ip.slice(0,ip.lastIndexOf("."))+".0/24"}]}));
      expect(saved.statusCode).toBe(201);
      ids.push(saved.json().id);
      expect((await config(ip)).headline).toBe(name);
    }
    const p = await plan("Shared uplink");
    const issue = (text:string,areaIds:string[]) => call("POST","/api/wifi/codes",{
      kind:"SHARED",text,planId:p.id,areaIds,validUntil:new Date(Date.now()+86_400_000)
    },desk);
    expect((await issue("ALLAREAS",[])).statusCode).toBe(201);
    expect((await issue("BADMIX",ids)).statusCode).toBe(400);
    expect((await issue("STAYHERE",[ids[0]])).statusCode).toBe(201);
    for (const [,ip] of hotels) expect((await signin({method:"code",code:"ALLAREAS"},ip)).statusCode).not.toBe(200);
    for (const [,ip] of hotels.slice(1)) expect((await signin({method:"code",code:"STAYHERE"},ip)).statusCode).not.toBe(200);
    expect((await signin({method:"code",code:"STAYHERE"},ROOMS)).statusCode).toBe(200);
    expect((await store.activeSessions()).map(s=>s.areaId)).toEqual([ids[0]]);
    expect((await call("POST","/api/wifi/areas",area({name:"Nested",methods:["code"],bindings:[{subnet:"10.10.20.0/26"}]}))).statusCode).toBe(409);
  });
});
