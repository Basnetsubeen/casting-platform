import type { PrismaClient } from "@prisma/client";
import { beforeEach, expect, it, vi } from "vitest";
import { registerIptvPlayback } from "../src/iptv/playback.js";
import { noHealth } from "../src/iptv/routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const channels = { findUnique: vi.fn(), findMany: vi.fn() };
const row = { id: "c1", number: 1, name: "A", kind: "TV", source: "udp://239.1.1.5:1234", backupSource: "udp://239.1.1.6:1234", isActive: true };
const post = (app: Awaited<ReturnType<typeof setup>>["app"], payload: unknown) => app.inject({ method: "POST", url: "/api/iptv/playback", payload: payload as object });

async function setup() {
  const { app, tokenFor } = await buildTestApp((a) => registerIptvPlayback(a, { iptvChannel: channels } as unknown as PrismaClient, noHealth));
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

it("403 for guest Wi-Fi before validation, rate limit or DB", async () => {
  const { app } = await setup();
  const body = { channelId: "c1", event: "started", source: "primary" };
  for (const remoteAddress of ["10.10.20.7", "::ffff:10.10.20.7"]) {
    for (const payload of [body, { junk: 1 }]) {
      const res = await app.inject({ method: "POST", url: "/api/iptv/playback", payload, remoteAddress });
      expect(res.statusCode).toBe(403);
      expect(res.json().message).toBe("Live TV isn't available on guest Wi-Fi.");
    }
  }
  expect(channels.findUnique).not.toHaveBeenCalled();
  // 60 guest posts did not use the counters: the default-IP budget is still full.
  for (let i = 0; i < 60; i++) await app.inject({ method: "POST", url: "/api/iptv/playback", payload: body, remoteAddress: "10.10.20.7" });
  for (let i = 0; i < 60; i++) expect((await post(app, body)).statusCode).toBe(204);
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
