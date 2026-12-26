import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerAreaRoutes } from "../src/area-routes.js";
import type { AreaInput } from "../src/areas.js";
import { howItLinks, type LinkInput } from "../src/links.js";
import type { GuestNetwork } from "../src/portal-networks.js";
import { registerPortalRoutes } from "../src/portal-routes.js";
import type { WifiReconciler } from "../src/wifi-reconcile.js";
import { registerWifiRoutes } from "../src/wifi-routes.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import { DEFAULT_PORTAL_SETTINGS } from "../src/wifi.js";
import { bearer, buildTestApp } from "./helpers.js";

const KEY = "a-key-both-sides-know-0123456789", GUEST = "10.10.20.37", OTHER = "10.10.20.99";
const area = (over: Partial<AreaInput> = {}): AreaInput => ({ name: "Guest rooms", kind: "ROOMS", bindings: [{ subnet: "10.10.20.0/24" }], portalId: null, methods: ["code"], freePlanId: null, roomPlanIds: [], vip: [], rememberDays: 0, landingUrl: null, password: null, stayOnPage: false, brand: null, ...over });
let app: FastifyInstance, store: MemoryWifiStore, it_: Record<string, string>, desk: Record<string, string>, up: boolean, asked: string[];
const plan = (name: string, over = {}) => store.createPlan({ name, downKbps: 5000, upKbps: 1000, maxDevices: 2, durationMinutes: 1440, ...over });
const add = (over: Partial<AreaInput> = {}) => store.createArea({ ...area(over), secret: "s3cret" });
const call = (method: "POST" | "PUT" | "DELETE" | "GET", url: string, payload?: object, headers = it_) => app.inject({ method, url, headers, payload });
const guest = (method: "POST" | "GET", url: string, payload?: object, ip = GUEST) => app.inject({ method, url, payload, remoteAddress: ip });
const soon = () => new Date(Date.now() + 86_400_000);

beforeEach(async () => {
  store = new MemoryWifiStore(); up = true; asked = [];
  const built = await buildTestApp((a) => {
    a.decorate("wifi", store);
    a.decorate("portal", { lookup: async (ip: string) => "aa:bb:cc:dd:ee:" + ip.split(".")[3].padStart(2, "0") } as never);
    a.decorate("reconciler", { kick: () => undefined } as unknown as WifiReconciler);
    a.decorate("pmsStore", { settings: async () => ({ adapter: "off" }) } as never);
    registerPortalRoutes(a, undefined, async (url) => { asked.push(url); return up; });
    registerWifiRoutes(a);
    registerAreaRoutes(a);
  });
  app = built.app;
  it_ = bearer((await built.tokenFor("IT_TECHNICIAN")).token);
  desk = bearer((await built.tokenFor("FRONT_DESK")).token);
});

describe("codes and areas stay linked", () => {
  it("an area can't be removed while codes only work there", async () => {
    const p = await plan("Event"), lobby = await add({ name: "Lobby" });
    const [code] = await store.createCodes(["ACME2027"], { kind: "SHARED", planId: p.id, validUntil: soon(), areaIds: [lobby.id], createdBy: "x" });
    const no = await call("DELETE", "/api/wifi/areas/" + lobby.id);
    expect(no.statusCode).toBe(409);
    expect(no.json().message).toBe("1 access code only works in Lobby. Revoke it first.");
    await store.updateCode(code.id, { revokedAt: new Date() });
    expect((await call("DELETE", "/api/wifi/areas/" + lobby.id)).statusCode).toBe(204);
  });
  it("a code can't be made where codes are switched off, or for a plan that is off", async () => {
    const p = await plan("Event"), old = await plan("Old", { active: false }), pool = await add({ name: "Pool", methods: ["terms"] });
    const make = (over: object) => call("POST", "/api/wifi/codes", { kind: "GUEST", planId: p.id, ...over }, desk);
    expect((await make({ areaIds: [pool.id] })).json().message).toBe("Guests in Pool can’t type a code. Switch access codes on there first.");
    expect((await make({ planId: old.id })).json().message).toMatch(/switched on/);
    expect((await make({})).statusCode).toBe(201);
  });
  it("a shared code can stop after a number of devices, however long ago they left", async () => {
    const p = await plan("Event");
    await add();
    expect((await call("POST", "/api/wifi/codes", { kind: "SHARED", planId: p.id, text: "WEDDING", maxUses: 1, maxDevices: 50, validUntil: soon() }, desk)).statusCode).toBe(201);
    const use = (ip: string) => guest("POST", "/api/portal/signin", { method: "code", code: "wedding" }, ip);
    const first = await use(GUEST);
    expect(first.statusCode).toBe(200);
    for (const s of await store.activeSessions()) await store.endSession(s.id, "EXPIRED", new Date());
    expect((await use(OTHER)).json().message).toMatch(/used by everyone it was made for/);
    expect((await use(GUEST)).statusCode).toBe(200);
  });
});

describe("how it fits together", () => {
  const net = (over: Partial<GuestNetwork> = {}): GuestNetwork => ({ id: "port2", name: "Guest Wi-Fi", subnet: "10.10.20.0/24", internet: true, pool: null, signIn: true, dhcp: true, nat: true, off: false, ...over });
  const input = (over: Partial<LinkInput> = {}): LinkInput => ({ networks: [net()], areas: [], pages: [], plans: [], codes: [], promos: [], settings: { ...DEFAULT_PORTAL_SETTINGS, methodTerms: true, methodCode: false, methodRoom: false }, now: new Date(), ...over });
  it("follows each network to its area, page, ways to sign in and plans", async () => {
    const free = await plan("Free", { isFreePlan: true }), fast = await plan("Fast", { priceCents: 1000 }), a = await add({ methods: ["terms", "room"], freePlanId: null, roomPlanIds: [fast.id], portalId: "p1" });
    const { networks } = howItLinks(input({ areas: [a], plans: [free, fast], pages: [{ id: "p1", name: "Rooms page", design: {}, createdAt: new Date(), updatedAt: new Date() }] }));
    expect(networks).toEqual([{ id: "port2", name: "Guest Wi-Fi", subnet: "10.10.20.0/24", signIn: true, dhcp: true, nat: true, off: false, area: { id: a.id, name: "Guest rooms" }, page: "Rooms page", ways: ["terms", "room"], plans: ["Free", "Fast"], codes: 0, problems: [] }]);
  });
  it("says what would stop a guest", async () => {
    const p = await plan("Event"), a = await add({ methods: ["terms"] });
    const [code] = await store.createCodes(["ACME2027"], { kind: "SHARED", planId: p.id, validUntil: soon(), areaIds: [a.id], createdBy: "x" });
    const problems = (over: Partial<LinkInput>) => { const r = howItLinks(input(over)); return [...r.networks.flatMap((n) => n.problems), ...r.problems]; };
    expect(problems({ areas: [a], plans: [p], codes: [code] })).toEqual(["Free sign-in has no plan that is on.", "1 access code only works here, but codes are switched off."]);
    expect(problems({ plans: [{ ...p, isFreePlan: true }], networks: [net({ internet: false })] })).toEqual(["Guests can sign in, but this network has no internet."]);
    expect(problems({ codes: [{ ...code, areaIds: ["gone"] }], plans: [{ ...p, isFreePlan: true }] })).toEqual(["1 access code only works in an area that no longer exists. Revoke it and make another."]);
    expect(problems({ areas: [{ ...a, bindings: [{ network: "vlan99", subnet: "10.9.0.0/24" }], methods: ["code"] }], networks: [] })).toEqual(["Guest rooms is on a network that no longer exists."]);
  });
  it("keeps guests on the page when the area says so", async () => {
    const p = await plan("Free");
    const a = await add({ methods: ["terms"], freePlanId: p.id, landingUrl: "https://bar.example/menu" });
    expect((await guest("GET", "/api/portal/config")).json().websiteUrl).toBe("https://bar.example/menu");
    await store.updateArea(a.id, { stayOnPage: true });
    expect((await guest("GET", "/api/portal/config")).json().websiteUrl).toBeNull();
  });
  it("shows no way to sign in where the page is off", () => {
    expect(howItLinks(input({ networks: [net({ signIn: false })] })).networks[0]).toMatchObject({ signIn: false, ways: [], plans: [], problems: [] });
  });
});

describe("a brand's own sign-in page", () => {
  const sign = (text: string, key = KEY) => createHmac("sha256", key).update(text).digest("hex");
  const answer = (nonce: string, planId = "", over: { exp?: number; key?: string } = {}) => { const exp = over.exp ?? Math.floor(Date.now() / 1000) + 60; return { nonce, plan: planId, exp, sig: sign(["ok", nonce, planId, exp].join("\n"), over.key) }; };
  const start = async (ip = GUEST) => { const r = await guest("POST", "/api/portal/brand/start", { back: "http://10.10.20.1:5173" }, ip); return { status: r.statusCode, url: r.statusCode === 200 ? new URL(r.json().url) : null }; };
  const brand = { url: "https://stay.example.com/wifi?hotel=1", key: KEY, fallback: "free" as const };
  let free: string, fast: string;
  beforeEach(async () => {
    free = (await plan("Free")).id; fast = (await plan("Fast")).id;
    await add({ methods: ["terms"], freePlanId: free, roomPlanIds: [fast], brand });
  });
  it("sends the guest there with a signed request that names no device", async () => {
    expect((await guest("GET", "/api/portal/config")).json()).toMatchObject({ brand: true });
    const { url } = await start(), q = Object.fromEntries(url!.searchParams);
    expect(url!.origin + url!.pathname).toBe("https://stay.example.com/wifi");
    expect(Object.keys(q).sort()).toEqual(["back", "hotel", "nonce", "sig", "ts"]);
    expect(q.sig).toBe(sign(["ask", q.nonce, q.ts, q.back].join("\n")));
    expect(q.back).toBe("http://10.10.20.1:5173/?view=portal");
  });
  it("connects the guest when the brand says so, once, on the plan it chose", async () => {
    const nonce = (await start()).url!.searchParams.get("nonce")!;
    expect((await guest("POST", "/api/portal/brand", answer(nonce, fast), OTHER)).statusCode).toBe(400);
    const ok = await guest("POST", "/api/portal/brand", answer(nonce, fast));
    expect(ok.json()).toMatchObject({ online: true, planName: "Fast" });
    expect((await guest("POST", "/api/portal/brand", answer(nonce, fast))).statusCode).toBe(400);
    expect((await store.activeSessions()).map((s) => s.planId)).toEqual([fast]);
  });
  it.each([["another key", { key: "b".repeat(32) }], ["an old answer", { exp: 1 }], ["an answer that lasts too long", { exp: Math.floor(Date.now() / 1000) + 90_000 }]])("refuses %s", async (_, over) => {
    const nonce = (await start()).url!.searchParams.get("nonce")!;
    expect((await guest("POST", "/api/portal/brand", answer(nonce, fast, over))).statusCode).toBe(400);
    expect(await store.activeSessions()).toEqual([]);
  });
  it("refuses a plan the area doesn't offer", async () => {
    const nonce = (await start()).url!.searchParams.get("nonce")!;
    expect((await guest("POST", "/api/portal/brand", answer(nonce, (await plan("Staff only")).id))).statusCode).toBe(400);
  });
  it("can't be skipped while it answers, and steps aside when it doesn't", async () => {
    expect((await guest("POST", "/api/portal/signin", { method: "terms" })).statusCode).toBe(403);
    up = false;
    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ["Date"] });
    try {
      expect((await guest("GET", "/api/portal/config")).json()).toMatchObject({ brand: false, methodTerms: true });
      expect((await guest("POST", "/api/portal/signin", { method: "terms" })).statusCode).toBe(200);
    } finally { vi.useRealTimers(); }
  });
  it("never shows the key again, and keeps it when the rest is saved", async () => {
    const [a] = (await call("GET", "/api/wifi/areas")).json();
    expect(JSON.stringify(a)).not.toContain(KEY);
    expect(a.brand).toEqual({ url: brand.url, fallback: "free", hasKey: true });
    const { id, passwordNow: _p, createdAt: _c, ...body } = a;
    const saved = await call("PUT", "/api/wifi/areas/" + id, { ...body, rememberDays: 3, brand: { url: brand.url, fallback: "code" } });
    expect(saved.json().message).toMatch(/access codes/);
    expect((await call("PUT", "/api/wifi/areas/" + id, { ...body, rememberDays: 3, brand: { url: brand.url, fallback: "free" } })).statusCode).toBe(200);
    expect((await store.areas())[0]).toMatchObject({ rememberDays: 3, brand });
  });
});
