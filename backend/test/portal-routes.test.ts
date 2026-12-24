import { Experience } from "../src/alerts/experience.js";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import type { AllowEntry, PortalClient } from "../src/portal-client.js";
import { endRoomStay, registerPortalRoutes } from "../src/portal-routes.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import { localDay } from "../src/wifi.js";
import { WifiReconciler } from "../src/wifi-reconcile.js";
import { buildTestApp } from "./helpers.js";

const GUEST_IP = "10.10.20.37";
const MOVED_IP = "10.10.20.38";
const MAC = "aa:bb:cc:dd:ee:01";

class FakeClient implements PortalClient {
  async putAllowlist(_e: AllowEntry[]) {}
  async counters() {
    return [];
  }
  async lookup(ip: string) {
    return ip === GUEST_IP || ip === MOVED_IP ? MAC : null;
  }
  async health() {
    return { ok: true, applied: true };
  }
}

let app: FastifyInstance;
let store: MemoryWifiStore;
let kicks: number;
let phoneLiveTv = false;
const db = { siteConfig: { findUnique: async () => ({ id: "iptv", payload: { phoneLiveTv } }) } };

async function setup() {
  store = new MemoryWifiStore();
  kicks = 0;
  const built = await buildTestApp((a) => {
    a.decorate("wifi", store);
    a.decorate("portal", new FakeClient());
    a.decorate("reconciler", { kick: () => void kicks++ } as unknown as WifiReconciler);
    registerPortalRoutes(a, db as unknown as PrismaClient);
  });
  app = built.app;
}

const signin = (payload: unknown, ip = GUEST_IP) =>
  app.inject({ method: "POST", url: "/api/portal/signin", payload: payload as object, remoteAddress: ip });

beforeEach(setup);

it("follows real sign-in through a transient portal outage and reloads sessions before retry", async()=>{
  const x=app.experience=new Experience();
  await store.createPlan({name:"Free",downKbps:1000,upKbps:500,maxDevices:1,durationMinutes:60,isFreePlan:true});
  const pushes:AllowEntry[][]=[];
  app.portal.putAllowlist=async entries=>{
    pushes.push(entries);
    if(pushes.length===1) throw new TypeError("disconnected");
  };
  const run=new WifiReconciler(store,app.portal,app.log,undefined,x);
  const stats=()=>x.report({services:[],conditions:[],skipped:[],events:[],recovery:"active"}).paths[0];
  expect((await signin({method:"terms"})).statusCode).toBe(200);
  expect(stats()).toMatchObject({pending:1,confirmed:0});
  expect(await run.runChecked()).toBe(true);
  expect(pushes).toHaveLength(2);
  expect(stats()).toMatchObject({pending:0,confirmed:1,retried:1,restored:1,recovered:1});
  await run.runChecked();
  expect(stats().confirmed).toBe(1);
});

it("never replays access for a session that ended during a failed push",async()=>{
  const x=app.experience=new Experience();
  await store.createPlan({name:"Free",downKbps:1000,upKbps:500,maxDevices:1,durationMinutes:60,isFreePlan:true});
  const pushes:AllowEntry[][]=[];
  app.portal.putAllowlist=async entries=>{
    pushes.push(entries);
    if(pushes.length===1) {
      await store.endSession((await store.activeSessions())[0].id,"EXPIRED",new Date());
      throw new TypeError("disconnected");
    }
  };
  await signin({method:"terms"});
  await new WifiReconciler(store,app.portal,app.log,undefined,x).runOnce();
  expect(pushes).toHaveLength(2);
  expect(pushes[1]).toEqual([]);
  expect(x.report({services:[],conditions:[],skipped:[],events:[],recovery:"active"}).paths[0].confirmed).toBe(0);
});

describe("GET /api/portal/config", () => {
  it("never tells guests about other areas, or trusts an address the phone claims", async () => {
    const page = await store.createPortal({ name: "Club", design: { headline: "Club" } });
    await store.createArea({ name: "Club floor", kind: "OTHER", bindings: [{ network: "vlan120", subnet: "10.10.20.32/28" }], portalId: page.id, methods: ["code"], freePlanId: null, roomPlanIds: [], vip: [], rememberDays: 0, landingUrl: null, password: null, secret: "hidden" });
    await store.savePortalSettings({ headline: "Default" });
    expect((await signin({ method: "terms" })).statusCode).toBe(403);
    for (const [remoteAddress, headline] of [[GUEST_IP, "Club"], ["10.10.20.48", "Default"], ["::1", "Default"]]) {
      const res = await app.inject({ url: "/api/portal/config", remoteAddress, headers: { "x-forwarded-for": GUEST_IP } });
      expect(res.json().headline).toBe(headline);
      expect(res.body).not.toMatch(/vlan120|Club floor|hidden/);
      expect(res.headers["cache-control"]).toContain("no-store");
    }
  });
  it("returns defaults merged with saved settings and the free plan", async () => {
    await store.savePortalSettings({ hotelName: "Hotel Lumen", brandColor: "#123456" });
    await store.createPlan({ name: "Free", downKbps: 2000, upKbps: 1000, maxDevices: 1, durationMinutes: 60, isFreePlan: true });
    const body = (await app.inject({ url: "/api/portal/config" })).json();
    expect(body).toMatchObject({
      hotelName: "Hotel Lumen",
      brandColor: "#123456",
      font: "system",
      methodTerms: true,
      methodCode: true,
      freePlan: { name: "Free", durationMinutes: 60 },
    });
  });

  it("sends the free plan's speed and the layout defaults the page needs", async () => {
    await store.createPlan({ name: "Free", downKbps: 10000, upKbps: 2000, maxDevices: 1, durationMinutes: 120, isFreePlan: true });
    const body = (await app.inject({ url: "/api/portal/config" })).json();
    expect(body.freePlan).toEqual({ name: "Free", durationMinutes: 120, downKbps: 10000, upKbps: 2000 });
    expect(body).toMatchObject({ layout: "card", theme: "light", showSpeed: true });
    expect(body).toMatchObject({ welcomeCast: true, welcomeMenus: true, welcomePages: true });
    expect(body).toMatchObject({ logoSize: 52, logoAlign: "left", logoPlate: false, showHotelName: true, backgroundFocusX: 50, backgroundFocusY: 50, backgroundDim: 35 });
    expect(body.freeNote).toBeTruthy();
    expect(body.codeHeading).toBeTruthy();
    expect(body.codeHint).toBeTruthy();
    expect(body.onlineText).toBeTruthy();
  });
});

describe("POST /api/portal/signin", () => {
  it("signs a device in on the free plan by accepting the terms", async () => {
    await store.createPlan({ name: "Free", downKbps: 2000, upKbps: 1000, maxDevices: 1, durationMinutes: 60, isFreePlan: true });
    const res = await signin({ method: "terms" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ online: true, planName: "Free" });
    const [s] = await store.activeSessions();
    expect(s).toMatchObject({ mac: MAC, ip: GUEST_IP, method: "TERMS", downKbps: 2000, upKbps: 1000 });
    expect(kicks).toBe(1);
  });

  it("answers 503 when there is no free plan", async () => {
    const res = await signin({ method: "terms" });
    expect(res.statusCode).toBe(503);
    expect(res.json().message).toBe("Free Wi-Fi isn't available right now. Ask the front desk.");
  });

  it("refuses a method the hotel switched off", async () => {
    await store.savePortalSettings({ methodTerms: false });
    const res = await signin({ method: "terms" });
    expect(res.statusCode).toBe(403);
    expect(res.json().message).toBe("This sign-in option is turned off.");
  });

  it("refuses a device it can't identify", async () => {
    const res = await signin({ method: "terms" }, "10.10.20.99");
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe("We couldn't identify your device. Reconnect to the Wi-Fi and try again.");
  });

  it("signs in with a code, starts its clock and applies its speed override", async () => {
    const plan = await store.createPlan({ name: "Premium", downKbps: 50000, upKbps: 10000, maxDevices: 2, durationMinutes: 1440 });
    const [c] = await store.createCodes(["ABCD2345"], { kind: "GUEST", planId: plan.id, createdBy: "fd", downKbps: 30000 });
    const res = await signin({ method: "code", code: " abcd-2345 " });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ online: true, planName: "Premium" });
    expect((await store.getCode(c.id))?.firstUsedAt).toBeInstanceOf(Date);
    const [s] = await store.activeSessions();
    expect(s).toMatchObject({ method: "CODE", codeId: c.id, downKbps: 30000, upKbps: 10000 });
  });

  it("explains why a code is refused", async () => {
    const plan = await store.createPlan({ name: "Premium", downKbps: 50000, upKbps: 10000, maxDevices: 1, durationMinutes: 1440 });
    const [c] = await store.createCodes(["FULL2345"], { kind: "GUEST", planId: plan.id, createdBy: "fd" });
    await store.startSession({ mac: "aa:bb:cc:dd:ee:09", ip: "10.10.20.50", method: "CODE", planId: plan.id, codeId: c.id, downKbps: 1, upKbps: 1, startedAt: new Date(), expiresAt: new Date(Date.now() + 3_600_000) });

    const unknown = await signin({ method: "code", code: "NOPE2345" });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().message).toBe("That code isn't valid. Check it and try again.");

    const full = await signin({ method: "code", code: "FULL2345" });
    expect(full.statusCode).toBe(400);
    expect(full.json().message).toBe("This code is already in use on 1 device. Ask the front desk.");
  });

  it("slows down code guessing after 10 wrong codes", async () => {
    for (let i = 0; i < 10; i++) expect((await signin({ method: "code", code: `WRONG${i}` })).statusCode).toBe(400);
    const res = await signin({ method: "code", code: "WRONGXX" });
    expect(res.statusCode).toBe(429);
    expect(res.json().message).toBe("Too many tries. Wait a few minutes or ask the front desk.");
  });

  it("counts guesses sent all at once against the limit", async () => {
    // A real database answers later; let the requests overlap as they would.
    const find = store.findCode.bind(store);
    store.findCode = async (c: string) => (await new Promise((r) => setTimeout(r, 20)), find(c));
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) => signin({ method: "code", code: `WRONG${i}` })));
    expect(results.filter((r) => r.statusCode === 429)).toHaveLength(20);
  });

  it("rejects a malformed body", async () => {
    expect((await signin({ method: "magic" })).statusCode).toBe(400);
  });
});

describe("GET /api/portal/status", () => {
  it("liveTv is true only for a CODE session with phone live TV switched on", async () => {
    const status = async () => (await app.inject({ url: "/api/portal/status", remoteAddress: GUEST_IP })).json();
    const start = (method: "TERMS" | "CODE") => store.startSession({ mac: MAC, ip: GUEST_IP, method, planId: "p", codeId: null, downKbps: 1, upKbps: 1, startedAt: new Date(), expiresAt: new Date(Date.now() + 3600_000) });
    phoneLiveTv = true;
    await start("TERMS");
    expect(await status()).toMatchObject({ online: true, liveTv: false });
    await start("CODE");
    expect(await status()).toMatchObject({ online: true, liveTv: true });
    phoneLiveTv = false;
    expect(await status()).toMatchObject({ online: true, liveTv: false });
  });

  it("is offline when the device came back on a different IP, so the guest can sign in again", async () => {
    await store.createPlan({ name: "Free", downKbps: 2000, upKbps: 1000, maxDevices: 1, durationMinutes: 60, isFreePlan: true });
    await signin({ method: "terms" });
    expect((await app.inject({ url: "/api/portal/status", remoteAddress: MOVED_IP })).json()).toEqual({ online: false });
    expect((await signin({ method: "terms" }, MOVED_IP)).statusCode).toBe(200);
    expect((await store.activeByMac(MAC))?.ip).toBe(MOVED_IP);
  });

  it("is offline, then online with the plan after sign-in", async () => {
    expect((await app.inject({ url: "/api/portal/status", remoteAddress: GUEST_IP })).json()).toEqual({ online: false });
    await store.createPlan({ name: "Free", downKbps: 2000, upKbps: 1000, maxDevices: 1, durationMinutes: 60, isFreePlan: true });
    await signin({ method: "terms" });
    expect((await app.inject({ url: "/api/portal/status", remoteAddress: GUEST_IP })).json()).toMatchObject({
      online: true,
      planName: "Free",
      downKbps: 2000,
      upKbps: 1000,
    });
  });
});

describe("GET /api/portal/assets/:id", () => {
  it("serves an uploaded image with caching", async () => {
    const { id } = await store.putAsset("image/png", Buffer.from([137, 80, 78, 71]));
    const res = await app.inject({ url: `/api/portal/assets/${id}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["cache-control"]).toBe("public, max-age=86400");
    expect(res.rawPayload).toEqual(Buffer.from([137, 80, 78, 71]));
    expect((await app.inject({ url: "/api/portal/assets/nope" })).statusCode).toBe(404);
  });
});

describe("room number and surname sign-in", () => {
  const NO_MATCH = "We couldn't match that room number and surname. Check them, or ask the front desk.";

  async function stayPlan(maxDevices = 2) {
    const plan = await store.createPlan({ name: "Stay", downKbps: 20000, upKbps: 5000, maxDevices, durationMinutes: 1440 });
    store.rooms.set("101", { isActive: true, guestName: "Jane Müller" });
    await store.savePortalSettings({ methodRoom: true, roomPlanId: plan.id });
    return plan;
  }

  it("signs a checked-in guest in on the hotel's stay plan, through a code kept for the stay", async () => {
    await stayPlan();
    const res = await signin({ method: "room", room: " 101 ", surname: "MULLER" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ online: true, planName: "Stay" });
    const [code] = [...store.codes.values()];
    expect(code).toMatchObject({ roomNumber: "101", kind: "GUEST", note: "Room 101" });
    const [s] = await store.activeSessions();
    expect(s).toMatchObject({ mac: MAC, method: "CODE", codeId: code.id, downKbps: 20000 });
    expect(kicks).toBe(1);
  });

  it("reuses the stay's code for the next sign-in instead of making a new one", async () => {
    await stayPlan();
    await signin({ method: "room", room: "101", surname: "Müller" });
    await signin({ method: "room", room: "101", surname: "Müller" }, MOVED_IP);
    expect(store.codes.size).toBe(1);
  });

  it("room sign-in matches the PMS surname", async () => {
    await stayPlan();
    store.rooms.set("101", { isActive: true, guestName: "MR Sam TAYLOR", lastName: "Taylor" });
    expect((await signin({ method: "room", room: "101", surname: "MR" })).statusCode).toBe(400);
    expect((await signin({ method: "room", room: "101", surname: "taylor" })).statusCode).toBe(200);
  });

  it("room sign-in matches any word of a staff-entered name", async () => {
    await stayPlan();
    store.rooms.set("101", { isActive: true, guestName: "Sam Taylor", lastName: null });
    expect((await signin({ method: "room", room: "101", surname: "Sam Taylor" })).statusCode).toBe(200);
    expect((await signin({ method: "room", room: "101", surname: "Taylor" }, MOVED_IP)).statusCode).toBe(200);
  });

  it("gives the same answer for a wrong surname, a title, an empty room and an unknown room", async () => {
    await stayPlan();
    store.rooms.set("102", { isActive: true, guestName: null });
    for (const body of [
      { room: "101", surname: "Smith" },
      { room: "101", surname: "Jane Mül" },
      { room: "102", surname: "Müller" },
      { room: "999", surname: "Müller" },
    ]) {
      const res = await signin({ method: "room", ...body });
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json().message).toBe(NO_MATCH);
    }
    expect(store.codes.size).toBe(0);
  });

  it("counts wrong guesses toward the same limit as wrong codes", async () => {
    await stayPlan();
    for (let i = 0; i < 10; i++) await signin({ method: "room", room: "101", surname: `guess${i}` });
    expect((await signin({ method: "room", room: "101", surname: "Müller" })).statusCode).toBe(429);
  });

  it("is refused when the hotel hasn't turned it on", async () => {
    store.rooms.set("101", { isActive: true, guestName: "Jane Müller" });
    expect((await signin({ method: "room", room: "101", surname: "Müller" })).statusCode).toBe(403);
  });

  it("ends the stay's Wi-Fi when the guest checks out", async () => {
    await stayPlan();
    await signin({ method: "room", room: "101", surname: "Müller" });
    const before = kicks;
    await endRoomStay(app, "101");
    const [code] = [...store.codes.values()];
    expect(code.revokedAt).toBeInstanceOf(Date);
    expect(kicks).toBe(before + 1);
    // A new guest in the same room gets a fresh code.
    store.rooms.set("101", { isActive: true, guestName: "Sam Lee" });
    expect((await signin({ method: "room", room: "101", surname: "Lee" })).statusCode).toBe(200);
    expect(store.codes.size).toBe(2);
  });
});

describe("fair use for guests", () => {
  const free = () => store.createPlan({ name: "Free", downKbps: 10_000, upKbps: 5000, maxDevices: 1, durationMinutes: 60, isFreePlan: true, dataMb: 500, slowDownKbps: 1500, slowUpKbps: 800 });

  it("doesn't let a blocked device sign in, and lets it back when the block ends", async () => {
    await free();
    await store.saveDeviceRules([MAC], { blocked: true, updatedBy: "it" } as never);
    const refused = await signin({ method: "terms" });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().message).toBe("This device can't use the Wi-Fi. Ask the front desk.");
    expect(await store.activeSessions()).toEqual([]);
    await store.removeDeviceRules([MAC]);
    expect((await signin({ method: "terms" })).statusCode).toBe(200);
  });

  it("tells a guest how much data is used and that the speed is lower", async () => {
    const plan = await free();
    await signin({ method: "terms" });
    const status = async () => (await app.inject({ url: "/api/portal/status", remoteAddress: GUEST_IP })).json();
    expect(await status()).toMatchObject({ downKbps: 10_000, data: { usedMb: 0, totalMb: 500, per: "DAY", slowed: false } });
    await store.addUsage(localDay(new Date()), MAC, "", plan.id, 400_000_000, 200_000_000);
    expect(await status()).toMatchObject({ downKbps: 1500, upKbps: 800, data: { usedMb: 600, totalMb: 500, slowed: true } });
  });
});
