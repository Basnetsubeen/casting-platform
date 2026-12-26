import type { PrismaClient } from "@prisma/client";
import { beforeEach, expect, it, vi } from "vitest";
import { IptvPlaybackDiagnostics, registerIptvPlayback } from "../src/iptv/playback.js";
import { noHealth } from "../src/iptv/routes.js";
import type { AllowEntry, PortalClient } from "../src/portal-client.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import { bearer, buildTestApp } from "./helpers.js";

const channels = { findUnique: vi.fn(), findMany: vi.fn() };
const row = { id: "c1", number: 1, name: "A", kind: "TV", source: "udp://239.1.1.5:1234", backupSource: "udp://239.1.1.6:1234", isActive: true };
const post = (app: Awaited<ReturnType<typeof setup>>["app"], payload: unknown) => app.inject({ method: "POST", url: "/api/iptv/playback", payload: payload as object });

const GUEST_MAC = "aa:bb:cc:dd:ee:07";
class FakePortal implements PortalClient {
  async putAllowlist(_e: AllowEntry[]) {}
  async counters() { return []; }
  async lookup(ip: string) { return ip === "10.10.20.7" ? GUEST_MAC : null; }
  async health() { return { ok: true, applied: true }; }
}
let wifi: MemoryWifiStore;
async function setup() {
  wifi = new MemoryWifiStore();
  const db = { iptvChannel: channels, siteConfig: { findUnique: async () => ({ id: "iptv", payload: { phoneLiveTv: true } }) } };
  const { app, tokenFor } = await buildTestApp((a) => {
    a.decorate("wifi", wifi);
    a.decorate("portal", new FakePortal());
    registerIptvPlayback(a, db as unknown as PrismaClient, noHealth);
  });
  return { app, tokenFor };
}
beforeEach(() => {
  vi.resetAllMocks();
  channels.findUnique.mockResolvedValue(row);
  channels.findMany.mockResolvedValue([row]);
});

it("counts starts, backup starts, fallbacks and unavailable", async () => {
  const { app, tokenFor } = await setup();
  const c = { channelId: "c1" };
  for (const body of [
    { ...c, event: "started", source: "primary" },
    { ...c, event: "started", source: "backup" },
    { ...c, event: "source_error", source: "primary", reason: "no_signal" },
    { ...c, event: "fallback", source: "primary", reason: "tune_failed" },
    { ...c, event: "unavailable", source: "backup", reason: "no_signal" },
  ]) expect((await post(app, body)).statusCode).toBe(204);
  const res = await app.inject({ method: "GET", url: "/api/admin/iptv/playback", headers: bearer((await tokenFor("CONTENT_EDITOR")).token) });
  expect(res.statusCode).toBe(200);
  expect(res.json()[0]).toMatchObject({ id: "c1", starts: 2, backupStarts: 1, fallbackSwitches: 1, unavailable: 1, lastSourceError: { source: "primary", reason: "no_signal" } });
});

it("rejects old reasons, extra fields and the old source name; 404 for inactive", async () => {
  const { app } = await setup();
  const c = { channelId: "c1", event: "source_error", source: "primary" };
  expect((await post(app, { ...c, reason: "decode" })).statusCode).toBe(400);
  expect((await post(app, { ...c, reason: "no_signal", extra: 1 })).statusCode).toBe(400);
  expect((await post(app, { ...c, source: "fallback", reason: "no_signal" })).statusCode).toBe(400);
  expect((await post(app, { channelId: "c1", event: "started", source: "primary", startupMs: 5 })).statusCode).toBe(400);
  channels.findUnique.mockResolvedValue({ isActive: false, backupSource: null });
  expect((await post(app, { channelId: "c1", event: "started", source: "primary" })).statusCode).toBe(404);
  channels.findUnique.mockResolvedValue({ isActive: true, backupSource: null });
  expect((await post(app, { channelId: "c1", event: "started", source: "backup" })).statusCode).toBe(404);
});

it("429 after 60 reports per IP per minute; admin route needs a role", async () => {
  const { app } = await setup();
  const body = { channelId: "c1", event: "started", source: "primary" };
  for (let i = 0; i < 60; i++) expect((await post(app, body)).statusCode).toBe(204);
  expect((await post(app, body)).statusCode).toBe(429);
  expect((await app.inject({ method: "GET", url: "/api/admin/iptv/playback" })).statusCode).toBe(401);
});

it("403 for guest Wi-Fi without a code session, before validation, rate limit or channel lookup", async () => {
  const { app } = await setup();
  const body = { channelId: "c1", event: "started", source: "primary" };
  for (const remoteAddress of ["10.10.20.7", "::ffff:10.10.20.7"]) {
    for (const payload of [body, { junk: 1 }]) {
      const res = await app.inject({ method: "POST", url: "/api/iptv/playback", payload, remoteAddress });
      expect(res.statusCode).toBe(403);
      expect(res.json().message).toBe("Sign in to the hotel Wi-Fi to watch TV.");
    }
  }
  expect(channels.findUnique).not.toHaveBeenCalled();
  // 60 guest posts did not use the counters: the default-IP budget is still full.
  for (let i = 0; i < 60; i++) await app.inject({ method: "POST", url: "/api/iptv/playback", payload: body, remoteAddress: "10.10.20.7" });
  for (let i = 0; i < 60; i++) expect((await post(app, body)).statusCode).toBe(204);
});

it("a guest-Wi-Fi phone with a CODE session can report", async () => {
  const { app } = await setup();
  await wifi.startSession({ mac: GUEST_MAC, ip: "10.10.20.7", method: "CODE", planId: "p", codeId: null, downKbps: 1, upKbps: 1, startedAt: new Date(), expiresAt: new Date(Date.now() + 3600_000) });
  const res = await app.inject({ method: "POST", url: "/api/iptv/playback", payload: { channelId: "c1", event: "started", source: "primary" }, remoteAddress: "10.10.20.7" });
  expect(res.statusCode).toBe(204);
});

it("21 TVs at their limit still leave room for another TV", async () => {
  const { app } = await setup();
  const body = { channelId: "c1", event: "started", source: "primary" };
  for (let tv = 1; tv <= 21; tv++) {
    const remoteAddress = `10.20.0.${tv}`;
    for (let i = 0; i < 60; i++) await app.inject({ method: "POST", url: "/api/iptv/playback", payload: body, remoteAddress });
    expect((await app.inject({ method: "POST", url: "/api/iptv/playback", payload: body, remoteAddress })).statusCode).toBe(429);
  }
  expect((await app.inject({ method: "POST", url: "/api/iptv/playback", payload: body, remoteAddress: "10.20.0.99" })).statusCode).toBe(204);
});

it("limits: 1024 TVs a minute, 6000 reports a minute in all, both reset next minute", async () => {
  let clock = Date.parse("2026-12-12T18:00:00Z");
  const spy = vi.spyOn(Date, "now").mockImplementation(() => clock);
  try {
    const { app } = await setup();
    const body = { channelId: "c1", event: "started", source: "primary" };
    const send = (ip: string) => app.inject({ method: "POST", url: "/api/iptv/playback", payload: body, remoteAddress: ip });
    const ip = (n: number) => `10.30.${n >> 8}.${n & 255}`;
    for (let n = 0; n < 1024; n++) expect((await send(ip(n))).statusCode).toBe(204);
    expect((await send(ip(1024))).statusCode).toBe(429); // a 1025th TV waits for the next minute
    expect((await send(ip(5))).statusCode).toBe(204); // known TVs carry on
    clock += 60_000;
    expect((await send(ip(1024))).statusCode).toBe(204);
    // 100 TVs at 60 use up the shared 6000 (the one above counts too).
    for (let n = 0; n < 100; n++) for (let i = n === 0 ? 1 : 0; i < 60; i++) await send(ip(2000 + n));
    expect((await send(ip(3000))).statusCode).toBe(429);
    clock += 60_000;
    expect((await send(ip(3000))).statusCode).toBe(204);
  } finally { spy.mockRestore(); }
});

it("diagnostics forget reports older than an hour", () => {
  let clock = 0;
  const d = new IptvPlaybackDiagnostics(() => clock);
  d.record({ channelId: "c1", event: "started", source: "primary" });
  clock = 60 * 60_000 - 1;
  expect(d.view(new Set(["c1"])).get("c1")?.summary.starts).toBe(1);
  clock = 60 * 60_000;
  expect(d.view(new Set(["c1"])).size).toBe(0);
});

it("keeps bounded recovery evidence separate from starts, failures and fallback counts", async () => {
  const {app,tokenFor} = await setup();
  const body = {channelId:"c1",event:"recovered",source:"primary",evidence:"frame",elapsedMs:350};
  for (const extra of [{elapsedMs:-1},{elapsedMs:1200001},{evidence:"audio"},{room:"101"},{evidence:"played"}])
    expect((await post(app,{...body,...extra})).statusCode).toBe(400);
  expect((await post(app,body)).statusCode).toBe(204);
  const got = await app.inject({ method:"GET",url:"/api/admin/iptv/playback",headers:bearer((await tokenFor("CONTENT_EDITOR")).token) });
  expect(got.json()[0]).toMatchObject({recoveries:1,starts:0,unavailable:0,fallbackSwitches:0,lastRecovery:{elapsedMs:350,evidence:"frame"}});
  channels.findUnique.mockResolvedValue({...row,kind:"RADIO"});
  expect((await post(app,body)).statusCode).toBe(400);
  expect((await post(app,{...body,evidence:"audio"})).statusCode).toBe(204);
  const d = new IptvPlaybackDiagnostics(() => 1000);
  d.record({event:"recovered",channelId:"c1",source:"primary",elapsedMs:20,evidence:"clock"});
  expect(d.windows(new Set(["c1"]),1010).size).toBe(0);
});
