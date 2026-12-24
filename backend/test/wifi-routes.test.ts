import type { FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import type { Role } from "../src/permissions.js";
import type { WifiReconciler } from "../src/wifi-reconcile.js";
import { registerWifiRoutes } from "../src/wifi-routes.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import { localDay } from "../src/wifi.js";
import { bearer, buildTestApp } from "./helpers.js";

let app: FastifyInstance;
let store: MemoryWifiStore;
let kicks: number;
let tokenFor: (role: Role) => Promise<{ token: string }>;

beforeEach(async () => {
  store = new MemoryWifiStore();
  kicks = 0;
  const built = await buildTestApp((a) => {
    a.decorate("wifi", store);
    a.decorate("reconciler", { kick: () => void kicks++, runOnce: async () => undefined, live: async () => { throw new Error("gateway down"); } } as unknown as WifiReconciler);
    registerWifiRoutes(a);
  });
  app = built.app;
  tokenFor = built.tokenFor;
});

async function as(role: Role, method: string, url: string, payload?: unknown) {
  const { token } = await tokenFor(role);
  return app.inject({ method: method as "GET", url, headers: bearer(token), payload: payload as object });
}

const planBody = { name: "Standard", downKbps: 10000, upKbps: 5000, maxDevices: 3, durationMinutes: 1440 };

async function plan(patch: Partial<typeof planBody & { isFreePlan: boolean }> = {}) {
  return store.createPlan({ ...planBody, ...patch });
}

describe("who can do what", () => {
  it.each([
    ["FRONT_DESK", "POST", "/api/wifi/plans", 403],
    ["FRONT_DESK", "GET", "/api/wifi/plans", 200],
    ["FRONT_DESK", "GET", "/api/wifi/codes", 200],
    ["FRONT_DESK", "GET", "/api/wifi/sessions", 200],
    ["FRONT_DESK", "GET", "/api/wifi/portal", 403],
    ["IT_TECHNICIAN", "GET", "/api/wifi/codes", 403],
    ["IT_TECHNICIAN", "GET", "/api/wifi/sessions", 200],
    ["IT_TECHNICIAN", "GET", "/api/wifi/portal", 200],
    ["CONTENT_EDITOR", "GET", "/api/wifi/sessions", 403],
    ["CONTENT_EDITOR", "GET", "/api/wifi/usage", 403],
    ["VIEWER", "GET", "/api/wifi/plans", 403],
  ] as const)("%s %s %s → %i", async (role, method, url, status) => {
    expect((await as(role, method, url)).statusCode).toBe(status);
  });
});

describe("plans", () => {
  it("creates a plan and validates its numbers", async () => {
    const res = await as("IT_TECHNICIAN", "POST", "/api/wifi/plans", planBody);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject(planBody);
    expect((await as("IT_TECHNICIAN", "POST", "/api/wifi/plans", { ...planBody, downKbps: 50 })).statusCode).toBe(400);
    expect((await as("IT_TECHNICIAN", "POST", "/api/wifi/plans", { ...planBody, maxDevices: 21 })).statusCode).toBe(400);
    expect((await as("IT_TECHNICIAN", "POST", "/api/wifi/plans", { ...planBody, durationMinutes: 10 })).statusCode).toBe(400);
    expect(kicks).toBe(1);
  });

  it("keeps one free plan", async () => {
    const a = await plan({ isFreePlan: true });
    const b = await plan({ name: "Free 2" });
    const res = await as("IT_TECHNICIAN", "PATCH", `/api/wifi/plans/${b.id}`, { isFreePlan: true });
    expect(res.statusCode).toBe(200);
    expect((await store.getPlan(a.id))?.isFreePlan).toBe(false);
    expect((await store.freePlan())?.id).toBe(b.id);
  });
});

describe("codes", () => {
  it("creates a batch of guest codes", async () => {
    const p = await plan();
    const res = await as("FRONT_DESK", "POST", "/api/wifi/codes", { kind: "GUEST", planId: p.id, count: 5, note: "Arrivals" });
    expect(res.statusCode).toBe(201);
    const codes = res.json() as { code: string; createdBy: string }[];
    expect(codes).toHaveLength(5);
    expect(new Set(codes.map((c) => c.code)).size).toBe(5);
    expect(codes[0].createdBy).toMatch(/^front_desk-/);
  });

  it.each([
    ["a shared code without an end", { kind: "SHARED", count: 1 }],
    ["a shared code ending before it starts", { kind: "SHARED", validFrom: "2026-12-05T10:00:00Z", validUntil: "2026-12-04T10:00:00Z" }],
    ["more than 200 codes", { kind: "GUEST", count: 201 }],
    ["an unknown plan", { kind: "GUEST", planId: "nope" }],
  ])("refuses %s", async (_label, body) => {
    const p = await plan();
    const res = await as("FRONT_DESK", "POST", "/api/wifi/codes", { planId: p.id, ...body });
    expect(res.statusCode).toBe(400);
  });

  it("lists codes with status, plan, expiry and devices online", async () => {
    const p = await plan();
    const [c] = await store.createCodes(["ABCD2345"], { kind: "GUEST", planId: p.id, createdBy: "fd" });
    await store.updateCode(c.id, { firstUsedAt: new Date() });
    await store.startSession({ mac: "m1", ip: "10.10.20.5", method: "CODE", planId: p.id, codeId: c.id, downKbps: 1, upKbps: 1, startedAt: new Date(), expiresAt: new Date(Date.now() + 3_600_000) });
    const [row] = (await as("FRONT_DESK", "GET", "/api/wifi/codes")).json();
    expect(row).toMatchObject({ code: "ABCD2345", status: "active", planName: "Standard", devicesOnline: 1 });
    expect(row.expiresAt).toBeTruthy();
  });

  it("revokes a code", async () => {
    const p = await plan();
    const [c] = await store.createCodes(["ABCD2345"], { kind: "GUEST", planId: p.id, createdBy: "fd" });
    expect((await as("FRONT_DESK", "POST", `/api/wifi/codes/${c.id}/revoke`)).statusCode).toBe(200);
    expect((await store.getCode(c.id))?.revokedAt).toBeInstanceOf(Date);
    expect(kicks).toBe(1);
  });

  it("extends a used guest code and its devices' sessions", async () => {
    const p = await plan();
    const [c] = await store.createCodes(["ABCD2345"], { kind: "GUEST", planId: p.id, createdBy: "fd" });
    const used = new Date(Date.now() - 3_600_000);
    await store.updateCode(c.id, { firstUsedAt: used });
    const exp = new Date(used.getTime() + 1440 * 60_000);
    const s = await store.startSession({ mac: "m1", ip: "10.10.20.5", method: "CODE", planId: p.id, codeId: c.id, downKbps: 1, upKbps: 1, startedAt: used, expiresAt: exp });
    expect((await as("FRONT_DESK", "POST", `/api/wifi/codes/${c.id}/extend`, { minutes: 60 })).statusCode).toBe(200);
    expect((await store.getCode(c.id))?.firstUsedAt?.getTime()).toBe(used.getTime() + 3_600_000);
    expect((await store.getSession(s.id))?.expiresAt.getTime()).toBe(exp.getTime() + 3_600_000);
  });

  it("extends a shared code's end date", async () => {
    const p = await plan();
    const until = new Date(Date.now() + 3_600_000);
    const [c] = await store.createCodes(["SHAR2345"], { kind: "SHARED", planId: p.id, createdBy: "fd", validUntil: until });
    await as("FRONT_DESK", "POST", `/api/wifi/codes/${c.id}/extend`, { minutes: 120 });
    expect((await store.getCode(c.id))?.validUntil?.getTime()).toBe(until.getTime() + 120 * 60_000);
  });
});

describe("sessions", () => {
  it("lists active sessions, disconnects one and overrides a speed", async () => {
    const p = await plan();
    const s = await store.startSession({ mac: "m1", ip: "10.10.20.5", method: "TERMS", planId: p.id, codeId: null, downKbps: 10000, upKbps: 5000, startedAt: new Date(), expiresAt: new Date(Date.now() + 3_600_000) });
    const [row] = (await as("FRONT_DESK", "GET", "/api/wifi/sessions?active=1")).json();
    expect(row).toMatchObject({ id: s.id, mac: "m1", planName: "Standard", code: null });

    expect((await as("IT_TECHNICIAN", "PATCH", `/api/wifi/sessions/${s.id}`, { downKbps: 2000, upKbps: 1000 })).statusCode).toBe(200);
    expect(await store.getSession(s.id)).toMatchObject({ downKbps: 2000, upKbps: 1000 });

    expect((await as("FRONT_DESK", "POST", `/api/wifi/sessions/${s.id}/disconnect`)).statusCode).toBe(200);
    expect((await store.getSession(s.id))?.endReason).toBe("DISCONNECTED");
    expect(kicks).toBe(2);
  });
});

describe("usage", () => {
  it("sums by day, code and device", async () => {
    const p = await plan();
    const [c] = await store.createCodes(["ABCD2345"], { kind: "GUEST", planId: p.id, createdBy: "fd" });
    await store.addUsage("2026-12-01", "m1", c.id, p.id, 100, 10);
    await store.addUsage("2026-12-01", "m2", "", p.id, 50, 5);
    await store.addUsage("2026-12-02", "m1", c.id, p.id, 30, 3);
    const body = (await as("IT_TECHNICIAN", "GET", "/api/wifi/usage?from=2026-12-01&to=2026-12-02")).json();
    expect(body.days).toEqual([
      { day: "2026-12-01", bytesDown: 150, bytesUp: 15, devices: 2 },
      { day: "2026-12-02", bytesDown: 30, bytesUp: 3, devices: 1 },
    ]);
    expect(body.codes).toEqual([{ codeId: c.id, code: "ABCD2345", bytesDown: 130, bytesUp: 13 }]);
    expect(body.topDevices[0]).toEqual({ mac: "m1", bytesDown: 130, bytesUp: 13 });
  });

  it("refuses a range over 90 days or a bad date", async () => {
    expect((await as("IT_TECHNICIAN", "GET", "/api/wifi/usage?from=2026-01-01&to=2026-12-01")).statusCode).toBe(400);
    expect((await as("IT_TECHNICIAN", "GET", "/api/wifi/usage?from=yesterday&to=2026-12-01")).statusCode).toBe(400);
  });
});

describe("portal design", () => {
  it("saves settings and validates them", async () => {
    const res = await as("IT_TECHNICIAN", "PUT", "/api/wifi/portal", { hotelName: "Hotel Lumen", brandColor: "#123abc", font: "serif" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ hotelName: "Hotel Lumen", brandColor: "#123abc", font: "serif", methodCode: true });
    expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/portal", { brandColor: "red" })).statusCode).toBe(400);
    expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/portal", { methodTerms: false, methodCode: false })).statusCode).toBe(400);
  });

  it("saves layout, theme, speed display and page text", async () => {
    const look = { layout: "cover", theme: "dark", showSpeed: false, freeNote: "Two hours on us", codeHeading: "Staying with us?", codeHint: "Ask at reception", onlineText: "Enjoy your stay" };
    const res = await as("IT_TECHNICIAN", "PUT", "/api/wifi/portal", look);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject(look);
    expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/portal", { layout: "carousel" })).statusCode).toBe(400);
    expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/portal", { theme: "neon" })).statusCode).toBe(400);
  });

  it("saves logo placement and background photo framing within limits", async () => {
    const plan = (await as("IT_TECHNICIAN", "POST", "/api/wifi/plans", planBody)).json();
    expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/portal", { methodRoom: true, roomPlanId: null })).statusCode).toBe(400);
    const room = await as("IT_TECHNICIAN", "PUT", "/api/wifi/portal", { methodRoom: true, roomPlanId: plan.id, roomHeading: "Staying with us?", roomButton: "Connect" });
    expect(room.json()).toMatchObject({ methodRoom: true, roomPlanId: plan.id, roomHeading: "Staying with us?" });
    expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/portal", { roomPlanId: "no-such-plan" })).statusCode).toBe(400);
    expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/portal", { methodRoom: false })).statusCode).toBe(200);
    const welcome = { welcomeCast: false, welcomeMenus: true, welcomePages: false };
    expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/portal", welcome)).json()).toMatchObject(welcome);
    expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/portal", { welcomeMenus: "yes" })).statusCode).toBe(400);
    const look = { logoSize: 96, logoAlign: "center", logoPlate: true, showHotelName: false, backgroundFocusX: 30, backgroundFocusY: 75, backgroundDim: 50 };
    const res = await as("IT_TECHNICIAN", "PUT", "/api/wifi/portal", look);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject(look);
    for (const bad of [{ logoSize: 10 }, { logoSize: 400 }, { logoAlign: "top" }, { backgroundFocusX: 101 }, { backgroundDim: 95 }]) {
      expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/portal", bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
  });

  it("uploads images within limits", async () => {
    const small = Buffer.alloc(1000, 1).toString("base64");
    const ok = await as("IT_TECHNICIAN", "POST", "/api/wifi/assets", { mime: "image/png", dataBase64: small });
    expect(ok.statusCode).toBe(201);
    expect(await store.getAsset(ok.json().id)).toMatchObject({ mime: "image/png" });
    expect((await as("IT_TECHNICIAN", "POST", "/api/wifi/assets", { mime: "image/gif", dataBase64: small })).statusCode).toBe(400);
    const photo = Buffer.alloc(3 * 1024 * 1024, 1).toString("base64");
    expect((await as("IT_TECHNICIAN", "POST", "/api/wifi/assets", { mime: "image/jpeg", dataBase64: photo })).statusCode).toBe(201);
    const big = Buffer.alloc(4 * 1024 * 1024 + 1, 1).toString("base64");
    expect([400, 413]).toContain((await as("IT_TECHNICIAN", "POST", "/api/wifi/assets", { mime: "image/png", dataBase64: big })).statusCode);
  });
});

describe("guest portal editor", () => {
  it("persists branded controls for authorized staff and rejects invalid drafts", async () => {
    const changes = {
      headline: "Welcome home", showNetwork: false, helpText: "Call reception", showHelp: true,
      codeLabel: "Voucher", roomField: "Suite", buttonShape: "pill", primaryMethod: "code",
      onlineHeading: "Enjoy your stay", castHeading: "Cast here", welcomeTv: false,
    };
    const url = "/api/wifi/portal";
    expect((await as("FRONT_DESK", "PUT", url, changes)).statusCode).toBe(403);
    expect((await as("IT_TECHNICIAN", "PUT", url, changes)).statusCode).toBe(200);
    for (const bad of [{ buttonShape: "test" }, { headline: "x".repeat(65) }, { primaryMethod: "invalid" },
      { roomField: " " }, { methodCode: false, methodTerms: true }, { termsText: "" }]) {
      expect((await as("IT_TECHNICIAN", "PUT", url, bad)).statusCode).toBe(400);
    }
    expect((await as("IT_TECHNICIAN", "GET", url)).json()).toMatchObject(changes);
  });
});

describe("devices let through without signing in", () => {
  const printer = { name: "Lobby printer", kind: "PRINTER", mac: "AA-BB-CC-DD-EE-20", downKbps: 5000, upKbps: 5000 };

  it("lets IT list, add and remove them, and refreshes the allowlist each time", async () => {
    expect((await as("FRONT_DESK", "GET", "/api/wifi/allowed-devices")).statusCode).toBe(403);
    const made = await as("IT_TECHNICIAN", "POST", "/api/wifi/allowed-devices", printer);
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({ mac: "aa:bb:cc:dd:ee:20", ip: null, createdBy: expect.any(String) });
    expect(kicks).toBe(1);
    expect((await as("IT_TECHNICIAN", "POST", "/api/wifi/allowed-devices", { ...printer, mac: "aa:bb:cc:dd:ee:20" })).statusCode).toBe(409);
    expect((await as("IT_TECHNICIAN", "GET", "/api/wifi/allowed-devices")).json()).toHaveLength(1);
    expect((await as("IT_TECHNICIAN", "DELETE", `/api/wifi/allowed-devices/${made.json().id}`)).statusCode).toBe(204);
    expect((await as("IT_TECHNICIAN", "DELETE", `/api/wifi/allowed-devices/${made.json().id}`)).statusCode).toBe(404);
    expect(kicks).toBe(2);
  });

  it("refuses bad addresses and fixed IPs off the guest network", async () => {
    expect((await as("IT_TECHNICIAN", "POST", "/api/wifi/allowed-devices", { ...printer, mac: "aa:bb:cc" })).statusCode).toBe(400);
    expect((await as("IT_TECHNICIAN", "POST", "/api/wifi/allowed-devices", { ...printer, ip: "10.10.40.5" })).statusCode).toBe(400);
    expect((await as("IT_TECHNICIAN", "POST", "/api/wifi/allowed-devices", { ...printer, ip: "10.10.20.80" })).statusCode).toBe(201);
  });
});

it("keeps the free plan an area depends on", async () => {
  const free = await plan({ isFreePlan: true });
  await store.createArea({ name: "Lounge", kind: "PUBLIC", bindings: [], portalId: null, methods: ["terms"], freePlanId: null, roomPlanIds: [], vip: [], rememberDays: 0, landingUrl: null, password: null, secret: "s" });
  for (const change of [{ active: false }, { isFreePlan: false }]) expect((await as("IT_TECHNICIAN", "PATCH", "/api/wifi/plans/" + free.id, change)).json().message).toMatch(/Lounge/);
});

describe("limits for single devices", () => {
  const macs = ["aa:bb:cc:dd:ee:01", "aa:bb:cc:dd:ee:02"];
  it("limits several devices at once and keeps what each already had", async () => {
    expect((await as("FRONT_DESK", "POST", "/api/wifi/device-rules", { macs: [macs[0]], label: "Bar till" })).statusCode).toBe(200);
    expect((await as("IT_TECHNICIAN", "POST", "/api/wifi/device-rules", { macs, downKbps: 5000, upKbps: 2000 })).statusCode).toBe(200);
    expect((await as("IT_TECHNICIAN", "GET", "/api/wifi/device-rules")).json()).toMatchObject([
      { mac: macs[0], label: "Bar till", downKbps: 5000 }, { mac: macs[1], label: "", downKbps: 5000 },
    ]);
    expect(kicks).toBe(2);
    expect((await as("FRONT_DESK", "POST", "/api/wifi/device-rules/clear", { macs })).statusCode).toBe(200);
    expect(await store.deviceRules()).toEqual([]);
  });
  it("refuses bad addresses, past end dates and staff without the permission", async () => {
    expect((await as("IT_TECHNICIAN", "POST", "/api/wifi/device-rules", { macs: ["nope"], blocked: true })).statusCode).toBe(400);
    expect((await as("IT_TECHNICIAN", "POST", "/api/wifi/device-rules", { macs, until: "2020-01-01T00:00:00Z" })).statusCode).toBe(400);
    expect((await as("VIEWER", "POST", "/api/wifi/device-rules", { macs, blocked: true })).statusCode).toBe(403);
    expect((await as("CONTENT_EDITOR", "GET", "/api/wifi/device-rules")).statusCode).toBe(403);
  });
});

it("saves busy hours, for IT only", async () => {
  const body = { busy: [{ days: [5, 6], from: "18:00", to: "23:30", percent: 60, planIds: [] }] };
  expect((await as("FRONT_DESK", "PUT", "/api/wifi/fair-use", body)).statusCode).toBe(403);
  expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/fair-use", { busy: [{ ...body.busy[0], from: "25:00" }] })).statusCode).toBe(400);
  expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/fair-use", body)).statusCode).toBe(200);
  expect((await as("FRONT_DESK", "GET", "/api/wifi/fair-use")).json()).toEqual({ ...body, standard: [] });
});

it("shows each device with its room, its allowance and why it is slower", async () => {
  const p = await store.createPlan({ ...planBody, dataMb: 100, slowDownKbps: 1000, slowUpKbps: 1000 });
  const [code] = await store.createCodes(["ROOM12"], { kind: "GUEST", planId: p.id, createdBy: "t", roomNumber: "1204" });
  const now = new Date();
  await store.startSession({ mac: "aa:bb:cc:dd:ee:01", ip: "10.10.20.5", method: "CODE", planId: p.id, codeId: code.id, downKbps: 10000, upKbps: 5000, startedAt: now, expiresAt: new Date(now.getTime() + 3_600_000) });
  await store.addUsage(localDay(now), "aa:bb:cc:dd:ee:01", code.id, p.id, 150_000_000, 0);
  expect((await as("FRONT_DESK", "GET", "/api/wifi/sessions?active=1")).json()).toMatchObject([
    { room: "1204", now: null, limit: { reason: "data", downKbps: 1000, usedBytes: 150_000_000, dataMb: 100 } },
  ]);
});
