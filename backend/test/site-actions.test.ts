import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerAudit } from "../src/audit.js";
import { runSite } from "../src/fleet/delegate.js";
import { execute } from "../src/fleet/execute.js";
import { registerFleet } from "../src/fleet/routes.js";
import { registerReview, type ReviewItem, type ReviewSource } from "../src/review.js";
import { holdImage, keepResult, siteAction, takeResult } from "../src/fleet/site-actions.js";
import { registerSite } from "../src/fleet/site.js";
import type { WifiReconciler } from "../src/wifi-reconcile.js";
import { registerWifiRoutes } from "../src/wifi-routes.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import { registerTvRoutes } from "../src/tv/routes.js";
import { MemoryTvStore } from "../src/tv/store.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerMediaRoutes } from "../src/media/routes.js";
import { MemoryMediaStore } from "../src/media/store.js";
import { Uploads } from "../src/media/uploads.js";
import type { ThemeJson } from "../src/tv/schema.js";
import { bearer, buildTestApp } from "./helpers.js";

afterEach(() => { delete process.env.FLEET_DELEGATION_ENABLED; });

async function hotel() {
  const store = new MemoryWifiStore();
  const built = await buildTestApp((a) => {
    a.decorate("wifi", store);
    a.decorate("reconciler", { kick: () => {}, runOnce: async () => undefined, live: async () => new Map() } as unknown as WifiReconciler);
    registerAudit(a);
    registerWifiRoutes(a);
  });
  const plan = await store.createPlan({ name: "Standard", downKbps: 10000, upKbps: 5000, maxDevices: 3, durationMinutes: 1440 });
  return { ...built, store, plan };
}

describe("page and TV changes relayed to the hotel", () => {
  const theme: ThemeJson = { colors: { primary: "#111111", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "rounded" };

  it("edits the guest page and publishes TV images and icons, never a pending head office draft", async () => {
    process.env.FLEET_DELEGATION_ENABLED = "1";
    const tv = new MemoryTvStore();
    const store = new MemoryWifiStore();
    const { app } = await buildTestApp((a) => {
      a.decorate("wifi", store);
      a.decorate("tv", tv);
      a.decorate("reconciler", { kick: () => {}, runOnce: async () => undefined, live: async () => new Map() } as unknown as WifiReconciler);
      registerWifiRoutes(a);
      registerTvRoutes(a);
    });
    try {
      expect(await runSite(app, { action: "portal.save", changes: { headline: "Welcome to Harbour", brandColor: "#123456" } }, "desk"))
        .toMatchObject({ state: "completed", data: { headline: "Welcome to Harbour", brandColor: "#123456" } });
      expect((await runSite(app, { action: "portal.get" }, "desk")).data).toMatchObject({ headline: "Welcome to Harbour" });

      const t = await tv.createTheme("Classic", theme, theme);
      const tiles = [{ id: "a", type: "cast" as const, label: "Cast", icon: "cast", items: "all" as const }];
      const k = await tv.createClass("Room", { themeId: t.id, showWelcome: true, showClock: true, showWeather: true, showAnnouncements: false, liveTv: "off", tiles },
        { themeId: t.id, showWelcome: true, showClock: true, showWeather: true, showAnnouncements: false, liveTv: "off", tiles });
      expect((await runSite(app, { action: "tv.get" }, "desk")).data).toMatchObject({ classes: [{ id: k.id, tiles: [{ id: "a", icon: "cast" }] }] });

      expect(await runSite(app, { action: "tv.theme", theme: t.id, logoUrl: "https://example.com/logo.png", backgroundImageUrl: null }, "desk"))
        .toMatchObject({ state: "completed", outcome: "TV images updated." });
      expect((await tv.theme(t.id))?.published?.logoUrl).toBe("https://example.com/logo.png");
      expect(await runSite(app, { action: "tv.icons", class: k.id, icons: { a: "tv" } }, "desk")).toMatchObject({ state: "completed" });
      expect((await tv.cls(k.id))?.published?.tiles[0].icon).toBe("tv");
      expect(await runSite(app, { action: "tv.icons", class: k.id, icons: { gone: "tv" } }, "desk")).toMatchObject({ state: "failed" });

      const now = (await tv.theme(t.id))!;
      await tv.updateTheme(t.id, now.version, { draft: { ...now.draft, font: "classic" } });
      expect(await runSite(app, { action: "tv.theme", theme: t.id, logoUrl: null, backgroundImageUrl: null }, "desk")).toMatchObject({ state: "failed" });
      expect((await tv.theme(t.id))?.published?.font).toBe("modern");
    } finally { await app.close(); }
  });

  it("takes a hotel website as https only and adds a missing https://", () => {
    const saved = (websiteUrl: string | null) => {
      const r = siteAction.safeParse({ action: "cast.save", changes: { websiteUrl } });
      return r.success && r.data.action === "cast.save" ? r.data.changes.websiteUrl : "refused";
    };
    expect(saved("https://www.example-hotel.com/perth?lang=en")).toBe("https://www.example-hotel.com/perth?lang=en");
    expect(saved(" www.example-hotel.com ")).toBe("https://www.example-hotel.com");
    expect([saved(""), saved(null)]).toEqual([null, null]);
    for (const bad of ["http://example-hotel.com", "javascript:alert(1)", "javascript://example.com/%0aalert(1)", "data:text/html,x",
      "https://hotel.com@evil.example", "mailto:a@example.com", "not a site", "localhost"]) expect(saved(bad), bad).toBe("refused");
  });

  it("accepts only https or same-server image links and known fields", () => {
    const ok = (logoUrl: string) => siteAction.safeParse({ action: "cast.save", changes: { logoUrl } }).success;
    expect(ok("https://cdn.example.com/a.png")).toBe(true);
    expect(ok("/media/a.png")).toBe(true);
    expect(ok("javascript:alert(1)")).toBe(false);
    expect(ok("//evil.example/a.png")).toBe(false);
    expect(ok("http://plain.example/a.png")).toBe(false);
    expect(siteAction.safeParse({ action: "cast.save", changes: { guestName: "x" } }).success).toBe(false);
    expect(siteAction.safeParse({ action: "portal.save", changes: { termsText: "x" } }).success).toBe(false);
  });
});

describe("images uploaded from the hub", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64");

  it("stores them in the hotel's media library or as the guest page logo, and never in task history", async () => {
    process.env.FLEET_DELEGATION_ENABLED = "1";
    const dir = await mkdtemp(join(tmpdir(), "hub-images-"));
    const wifi = new MemoryWifiStore();
    const { app } = await buildTestApp((a) => {
      a.decorate("media", new MemoryMediaStore());
      a.decorate("uploads", new Uploads(dir, { freeBytes: async () => 100 * 1024 ** 3 }));
      a.decorate("tv", new MemoryTvStore());
      a.decorate("wifi", wifi);
      a.decorate("reconciler", { kick: () => {}, runOnce: async () => undefined, live: async () => new Map() } as unknown as WifiReconciler);
      registerAudit(a);
      registerMediaRoutes(a, { dir });
      registerWifiRoutes(a);
    });
    try {
      const up = await runSite(app, { action: "media.upload", name: "Lobby", mime: "image/png", dataBase64: PNG }, "desk");
      expect(up).toMatchObject({ state: "completed", data: { url: expect.stringMatching(/^\/media\/files\/[\w-]+$/) } });
      const file = await app.inject({ url: (up.data as { url: string }).url });
      expect(file.statusCode).toBe(200);
      expect(file.rawPayload.toString("base64")).toBe(PNG);
      expect(await runSite(app, { action: "media.upload", name: "Not an image", mime: "image/png", dataBase64: Buffer.from("hello").toString("base64") }, "desk"))
        .toMatchObject({ state: "failed" });

      expect(await runSite(app, { action: "portal.image", slot: "logo", mime: "image/png", dataBase64: PNG }, "desk")).toMatchObject({ state: "completed" });
      const logo = (await wifi.getPortalSettings()).logoAssetId;
      expect(logo && (await wifi.getAsset(logo))?.data.toString("base64")).toBe(PNG);

      const createMany = vi.fn().mockResolvedValue({ count: 1 });
      const local = { fleetTask: { createMany, update: vi.fn() } } as unknown as PrismaClient;
      const job = { id: randomUUID(), hotelId: "au-1", actor: "desk", expires: new Date(Date.now() + 60_000).toISOString(),
        payload: { kind: "site", request: { action: "portal.image", slot: "background", mime: "image/png", dataBase64: PNG } } };
      expect(await execute(local, "au-1", job, async () => ({}), (r, a) => runSite(app, r, a))).toMatchObject({ state: "completed" });
      expect(JSON.stringify(createMany.mock.calls)).not.toContain(PNG);
    } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
  });

  it("holds the image at the hub, outside the task row, and hands it to the hotel once", async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const hotelRow = { id: "au-1", keyHash: "k", received: new Date(), inventory: { configuration: {} }, staffRights: ["site.content.tv"] };
    const sendTx = { $queryRaw: vi.fn(), fleetHotel: { findUnique: vi.fn().mockResolvedValue(hotelRow) }, fleetTask: { createMany, updateMany: vi.fn() } };
    const hubDb = { $transaction: (run: (v: typeof sendTx) => Promise<unknown>) => run(sendTx) } as unknown as PrismaClient;
    const hub = await buildTestApp((a) => registerSite(a, hubDb));
    const id = randomUUID();
    const request = { action: "media.upload", name: "Lobby", mime: "image/png", dataBase64: PNG };
    try {
      const me = await hub.tokenFor("SITE_STAFF");
      await hub.store.update(me.user.id, { fleetHotels: ["au-1"], siteRights: ["site.content.tv"] });
      const sent = await hub.app.inject({ method: "POST", url: "/api/site/hotels/au-1/actions", headers: bearer(me.token), payload: { id, request } });
      expect(sent.statusCode).toBe(202);
      expect(createMany.mock.calls[0][0].data[0].payload).toEqual({ kind: "site", request: { ...request, dataBase64: "" } });
    } finally { await hub.app.close(); }

    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: "au-1" }]),
      user: { findUnique: vi.fn().mockResolvedValue({ active: true, role: "SITE_STAFF", fleetHotels: ["au-1"], siteRights: ["site.content.tv"] }) },
      fleetHotel: { findUnique: vi.fn().mockResolvedValue({ staffRights: ["site.content.tv"] }) },
      fleetTask: { updateMany },
    };
    const candidate = { id, state: "queued", kind: "site", actorId: "u", actor: "desk", expires: new Date(), payload: { kind: "site", request: { ...request, dataBase64: "" } } };
    const db = {
      fleetHotel: { findFirst: vi.fn().mockResolvedValue({ id: "au-1" }) },
      fleetTask: { findUnique: vi.fn().mockResolvedValue(candidate), updateMany },
      $transaction: (run: (v: typeof tx) => Promise<unknown>) => run(tx),
    } as unknown as PrismaClient;
    const { app } = await buildTestApp((a) => registerFleet(a, db));
    try {
      const next = () => app.inject({ url: "/api/fleet/report/au-1/next", method: "POST", headers: bearer("a".repeat(64)), payload: {} });
      const first = await next();
      expect(first.json().payload.request.dataBase64).toBe(PNG);
      expect((await next()).statusCode).toBe(204);
      expect(updateMany).toHaveBeenLastCalledWith({ where: { id, state: "claimed" }, data: expect.objectContaining({ state: "failed" }) });
    } finally { await app.close(); }
  });

  it("limits uploads to images under 4 MB", () => {
    const ok = (mime: string, dataBase64: string) => siteAction.safeParse({ action: "portal.image", slot: "logo", mime, dataBase64 }).success;
    expect(ok("image/png", PNG)).toBe(true);
    expect(ok("image/svg+xml", PNG)).toBe(false);
    expect(ok("image/png", "not base64!")).toBe(false);
    expect(ok("image/png", "A".repeat(5_600_004))).toBe(false);
    holdImage("unused", PNG);
  });
});

describe("decisions relayed to the hotel", () => {
  const MAC = "02:00:00:00:be:ef";
  async function waiting() {
    process.env.FLEET_DELEGATION_ENABLED = "1";
    const decided: string[] = [], item = (id: string, title: string, facts: ReviewItem["facts"]): ReviewItem => ({ id, product: "security", title, detail: `Seen at 10.1.2.3 as ${MAC}`, at: 1, level: "critical", facts, alert: title,
      choices: [{ id: "keep", label: "Keep it out", does: "It stays cut off." }] });
    const source = (id: string, needs: ReviewSource["needs"], items: ReviewItem[]): ReviewSource => ({ id, name: id, needs, kind: "security", list: async () => ({ items, past: [] }), decide: async (i, choice, who, note) => { decided.push([id, i, choice, who.name, note].join("|")); } });
    const built = await buildTestApp((a) => { registerReview(a, [
      source("security", "network.manage", [item("hold/" + MAC, "Talked to malware", [{ label: "Device", value: "Guest phone" }, { label: "Hardware address", value: MAC }, { label: "Address", value: "10.1.2.3" }, { label: "Network", value: "Guest Wi-Fi" }])]),
      source("iptv", "content.manage", [item("dark/c1", "40 Jazz Radio is off the guest list", [])]),
      source("staff", "users.manage", [item("signin/1", "boss signs in from a new browser", [])]),
    ]); });
    return { ...built, decided };
  }
  type Row = { id: string; title: string; facts: { label: string; value: string }[] };

  it("sends the hub what waits, without the device's address, its name or a held sign-in", async () => {
    const { app } = await waiting();
    try {
      const r = await runSite(app, { action: "review.list" }, "desk"), rows = (r.data as { items: Row[] }).items;
      expect(rows.map((i) => i.title)).toEqual(["Talked to malware", "40 Jazz Radio is off the guest list"]);
      expect(rows[0].facts).toEqual([{ label: "Hardware address", value: "…BEEF" }, { label: "Network", value: "Guest Wi-Fi" }]);
      expect(JSON.stringify(r)).not.toMatch(/02:00:00|10\.1\.2\.3|Guest phone|boss/);
    } finally { await app.close(); }
  });

  it("decides through the hotel's own route, and says so when it is already settled", async () => {
    const { app, decided } = await waiting();
    try {
      const [first] = ((await runSite(app, { action: "review.list" }, "desk")).data as { items: Row[] }).items;
      expect(await runSite(app, { action: "review.decide", item: first.id, choice: "keep", note: "Called the hotel" }, "desk")).toMatchObject({ state: "completed" });
      expect(decided).toEqual([`security|hold/${MAC}|keep|hub:desk|Called the hotel`]);
      expect(await runSite(app, { action: "review.decide", item: "0123456789abcdef", choice: "keep", note: "" }, "desk")).toMatchObject({ state: "failed", outcome: expect.stringContaining("already") });
    } finally { await app.close(); }
  });
});

describe("actions relayed to the hotel", () => {
  it("does nothing until the hotel opts in", async () => {
    const { app } = await hotel();
    try {
      expect(await runSite(app, { action: "codes.list" }, "desk")).toMatchObject({ state: "failed" });
    } finally { await app.close(); }
  });

  it("lists, adds and removes allowed devices through the hotel's own routes", async () => {
    process.env.FLEET_DELEGATION_ENABLED = "1";
    const { app, store } = await hotel();
    try {
      const device = { name: "Lobby printer", kind: "PRINTER" as const, mac: "aa:bb:cc:dd:ee:20", ip: null, downKbps: 5000, upKbps: 5000 };
      const added = await runSite(app, { action: "devices.add", device }, "desk");
      expect(added).toMatchObject({ state: "completed", data: [{ name: "Lobby printer", mac: "aa:bb:cc:dd:ee:20" }] });
      expect((await store.allowedDevices())[0].createdBy).toBe("hub:desk");
      expect(await runSite(app, { action: "devices.add", device }, "desk")).toMatchObject({ state: "failed", outcome: "That device is already on the list." });
      expect(await runSite(app, { action: "devices.add", device: { ...device, mac: "aa:bb:cc:dd:ee:21", ip: "10.10.40.5" } }, "desk")).toMatchObject({ state: "failed" });
      const [row] = (await runSite(app, { action: "devices.list" }, "desk")).data as { id: string }[];
      expect(await runSite(app, { action: "devices.remove", device: row.id }, "desk")).toMatchObject({ state: "completed", data: [] });
      expect(await runSite(app, { action: "devices.remove", device: row.id }, "desk")).toMatchObject({ state: "failed" });
    } finally { await app.close(); }
  });

  it("runs Wi-Fi actions through the hotel's own routes, masking guest devices", async () => {
    process.env.FLEET_DELEGATION_ENABLED = "1";
    const { app, store, plan } = await hotel();
    try {
      const s = await store.startSession({ mac: "aa:bb:cc:dd:ee:1f", ip: "10.10.20.5", method: "TERMS", planId: plan.id, codeId: null,
        downKbps: 10000, upKbps: 5000, startedAt: new Date(), expiresAt: new Date(Date.now() + 3_600_000) });
      const guests = await runSite(app, { action: "guests.list" }, "desk");
      expect(guests).toMatchObject({ state: "completed", data: [{ id: s.id, device: "…EE1F", plan: "Standard" }] });
      expect(JSON.stringify(guests)).not.toMatch(/aa:bb|10\.10\.20/);

      expect(await runSite(app, { action: "guests.speed", session: s.id, downKbps: 2000, upKbps: 1000 }, "desk"))
        .toMatchObject({ state: "completed" });
      expect((await store.getSession(s.id))?.downKbps).toBe(2000);
      expect(await runSite(app, { action: "guests.speed", session: "gone", downKbps: 2000, upKbps: 1000 }, "desk"))
        .toMatchObject({ state: "failed", outcome: "That device has disconnected." });

      const made = await runSite(app, { action: "codes.create", kind: "GUEST", planId: plan.id, count: 2 }, "desk");
      expect(made).toMatchObject({ state: "completed", outcome: "Created 2 access codes." });
      const [first] = made.data as { id: string; code: string }[];
      const listed = await runSite(app, { action: "codes.list" }, "desk");
      expect(listed.data).toMatchObject({ plans: [{ id: plan.id, name: "Standard" }] });
      expect((listed.data as { codes: unknown[] }).codes).toHaveLength(2);
      expect(await runSite(app, { action: "codes.revoke", code: first.id }, "desk")).toMatchObject({ state: "completed" });
      expect((await store.getCode(first.id))?.revokedAt).toBeTruthy();
      expect(await runSite(app, { action: "codes.create", kind: "GUEST", planId: "nope", count: 1 }, "desk"))
        .toMatchObject({ state: "failed" });

      // Changes are in the hotel's own audit log under the hub user's name.
      const audit = await app.users.listAudit(20);
      expect(audit).toContainEqual(expect.objectContaining({ username: "hub:desk", route: "/api/wifi/codes", status: 201 }));
      // A relay token works only during its own call.
      const stale = app.jwt.sign({ sub: "fleet-relay", username: "hub:x", role: "ADMINISTRATOR", relay: randomUUID() });
      expect((await app.inject({ url: "/api/wifi/codes", headers: bearer(stale) })).statusCode).toBe(401);
    } finally { await app.close(); }
  });

  it("returns read results to the hub but keeps them out of the hotel's task history", async () => {
    const update = vi.fn();
    const db = { fleetTask: { createMany: vi.fn().mockResolvedValue({ count: 1 }), update } } as unknown as PrismaClient;
    const task = { id: randomUUID(), actor: "desk", hotelId: "au-1", expires: new Date(Date.now() + 60000).toISOString(),
      payload: { kind: "site", request: { action: "guests.list" } } };
    const site = vi.fn().mockResolvedValue({ state: "completed", outcome: "1 guest device online.", data: [{ device: "…EE1F" }] });
    const result = await execute(db, "au-1", task, vi.fn(), site);
    expect(site).toHaveBeenCalledWith({ action: "guests.list" }, "desk");
    expect(result).toMatchObject({ state: "completed", data: [{ device: "…EE1F" }] });
    expect(update.mock.calls[0][0].data).not.toHaveProperty("data");
    // Older hotels without the runner refuse instead of guessing.
    expect(await execute(db, "au-1", { ...task, id: randomUUID() }, vi.fn())).toMatchObject({ state: "failed" });
  });

  it("validates actions strictly", () => {
    for (const bad of [
      { action: "codes.delete" },
      { action: "guests.speed", session: "../x", downKbps: 2000, upKbps: 1000 },
      { action: "guests.speed", session: "s1", downKbps: 1, upKbps: 1000 },
      { action: "codes.create", kind: "GUEST", planId: "p", count: 500 },
      { action: "codes.list", extra: 1 },
    ]) expect(siteAction.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it("gives a hotel's answer only to the account that asked", () => {
    keepResult("t1", "me", [1]);
    expect(takeResult("t1", "someone-else")).toBeUndefined();
    expect(takeResult("t1", "me")).toEqual([1]);
  });
});

describe("hub side", () => {
  const request = { action: "codes.list" } as const;

  it("cancels a queued site action if the staff member lost the right", async () => {
    const updateMany = vi.fn();
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: "au-1" }]),
      user: { findUnique: vi.fn().mockResolvedValue({ active: true, role: "SITE_STAFF", fleetHotels: ["au-1"], siteRights: ["site.wifi.codes"] }) },
      fleetHotel: { findUnique: vi.fn().mockResolvedValue({ staffRights: ["site.devices.view"] }) },
      fleetTask: { updateMany },
    };
    const db = {
      fleetHotel: { findFirst: vi.fn().mockResolvedValue({ id: "au-1" }) },
      fleetTask: { findUnique: vi.fn().mockResolvedValue({ id: "t", state: "queued", kind: "site", actorId: "u", payload: { kind: "site", request } }) },
      $transaction: (run: (v: typeof tx) => Promise<unknown>) => run(tx),
    } as unknown as PrismaClient;
    const { app } = await buildTestApp((a) => registerFleet(a, db));
    try {
      const reply = await app.inject({ url: "/api/fleet/report/au-1/next", method: "POST", headers: bearer("a".repeat(64)), payload: {} });
      expect(reply.statusCode).toBe(204);
      expect(updateMany).toHaveBeenCalledWith({ where: { id: "t", state: "queued" }, data: expect.objectContaining({ state: "cancelled", outcome: "Access changed." }) });
    } finally { await app.close(); }
  });

  it("queues only actions the account and hotel both allow, at the account's own hotels", async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const hotelRow = { id: "au-1", keyHash: "k", received: new Date(), inventory: { configuration: {} }, staffRights: ["site.wifi.codes"] };
    const tx = {
      $queryRaw: vi.fn(),
      fleetHotel: { findUnique: vi.fn().mockResolvedValue(hotelRow) },
      fleetTask: { createMany, updateMany: vi.fn() },
    };
    const db = { $transaction: (run: (v: typeof tx) => Promise<unknown>) => run(tx) } as unknown as PrismaClient;
    const { app, tokenFor, store } = await buildTestApp((a) => registerSite(a, db));
    try {
      const me = await tokenFor("SITE_STAFF");
      await store.update(me.user.id, { fleetHotels: ["au-1"], siteRights: ["site.wifi.codes", "site.guests.view"] });
      const post = (hotelId: string, req: object) => app.inject({ method: "POST", url: `/api/site/hotels/${hotelId}/actions`,
        headers: bearer(me.token), payload: { id: randomUUID(), request: req } });
      expect((await post("au-1", request)).statusCode).toBe(202);
      expect(createMany.mock.calls[0][0].data[0]).toMatchObject({ kind: "site", actorId: me.user.id, payload: { kind: "site", request } });
      // The hotel doesn't allow guest devices, so neither side's right alone is enough.
      expect((await post("au-1", { action: "guests.list" })).statusCode).toBe(403);
      expect((await post("au-2", request)).statusCode).toBe(404);
      expect((await post("au-1", { action: "codes.list", sql: 1 })).statusCode).toBe(400);
      expect(createMany).toHaveBeenCalledOnce();
    } finally { await app.close(); }
  });
});
