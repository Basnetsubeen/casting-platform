import { Prisma, type PrismaClient } from "@prisma/client";
import { beforeEach, expect, it, vi } from "vitest";
import { buildTestApp, bearer } from "./helpers.js";
import { noHealth, registerIptvRoutes } from "../src/iptv/routes.js";

const url = "/api/admin/iptv/channels";
const body = { number: 10, name: "Hotel TV", kind: "TV", source: "udp://@239.1.1.5:1234", isActive: true };
const channels = { findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() };
const refreshTargets = vi.fn(async () => {});

async function setup() {
  const { app, tokenFor } = await buildTestApp((a) =>
    registerIptvRoutes(a, { iptvChannel: channels, siteConfig: { findUnique: async () => null } } as unknown as PrismaClient, { ...noHealth, refreshTargets }));
  return { app, h: bearer((await tokenFor("CONTENT_EDITOR")).token), tokenFor };
}
beforeEach(() => { vi.resetAllMocks(); refreshTargets.mockResolvedValue(); });

it("creates a channel with the normalised source", async () => {
  const { app, h } = await setup();
  channels.create.mockImplementation(async ({ data }) => ({ id: "c1", version: 1, ...data }));
  const res = await app.inject({ method: "POST", url, headers: h, payload: body });
  expect(res.statusCode).toBe(201);
  expect(channels.create.mock.calls[0][0].data.source).toBe("udp://239.1.1.5:1234");
  expect(refreshTargets).toHaveBeenCalled();
});

it("409 on a duplicate number", async () => {
  const { app, h } = await setup();
  channels.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "x" }));
  const res = await app.inject({ method: "POST", url, headers: h, payload: body });
  expect(res.statusCode).toBe(409);
  expect(res.json().message).toBe("That channel number is already in use.");
});

it("400 when the backup equals the primary", async () => {
  const { app, h } = await setup();
  const res = await app.inject({ method: "POST", url, headers: h, payload: { ...body, backupSource: "udp://239.1.1.5:1234" } });
  expect(res.statusCode).toBe(400);
  expect(res.json().message).toBe("Use a different address for the backup source.");
  expect(channels.create).not.toHaveBeenCalled();
});

it("PUT replaces the channel: a left-out backup or guide ID is cleared", async () => {
  const { app, h } = await setup();
  channels.updateMany.mockResolvedValue({ count: 1 });
  const res = await app.inject({ method: "PUT", url: `${url}/c1`, headers: h, payload: { ...body, version: 1 } });
  expect(res.statusCode).toBe(204);
  expect(channels.updateMany.mock.calls[0][0].data).toMatchObject({ backupSource: null, guideId: null });
});

it("400 for a non-multicast source; 403 for a role without content.manage", async () => {
  const { app, h, tokenFor } = await setup();
  const http = await app.inject({ method: "POST", url, headers: h, payload: { ...body, source: "http://example.com/live.m3u8" } });
  expect(http.statusCode).toBe(400);
  const viewer = bearer((await tokenFor("VIEWER")).token);
  for (const req of [
    { method: "POST" as const, url, payload: body },
    { method: "PUT" as const, url: `${url}/c1`, payload: { ...body, version: 1 } },
    { method: "DELETE" as const, url: `${url}/c1?version=1` },
    { method: "POST" as const, url: "/api/admin/iptv/import", payload: "#EXTM3U", headers: { "content-type": "text/plain" } },
  ]) expect((await app.inject({ ...req, headers: { ...viewer, ...req.headers } })).statusCode).toBe(403);
  expect(channels.create).not.toHaveBeenCalled();
});

it("409 on a stale version for PUT and DELETE", async () => {
  const { app, h } = await setup();
  channels.updateMany.mockResolvedValue({ count: 0 });
  channels.deleteMany.mockResolvedValue({ count: 0 });
  const put = await app.inject({ method: "PUT", url: `${url}/c1`, headers: h, payload: { ...body, version: 1 } });
  const del = await app.inject({ method: "DELETE", url: `${url}/c1?version=1`, headers: h });
  for (const res of [put, del]) {
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe("This channel changed or was removed. Reload the lineup.");
  }
  expect(refreshTargets).not.toHaveBeenCalled();
});

it("public list: active only, preferred primary", async () => {
  const { app } = await setup();
  channels.findMany.mockResolvedValue([{ id: "c1", number: 1, name: "A", kind: "TV", source: "udp://239.1.1.5:1234", backupSource: null }]);
  const res = await app.inject({ url: "/api/iptv/channels" });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual([{ id: "c1", number: 1, name: "A", kind: "TV", source: "udp://239.1.1.5:1234", backupSource: null, preferred: "primary" }]);
  expect(channels.findMany.mock.calls[0][0].where).toEqual({ isActive: true });
});

it("guest Wi-Fi gets 403 and no multicast address", async () => {
  const { app } = await setup();
  const res = await app.inject({ url: "/api/iptv/channels", remoteAddress: "::ffff:10.10.20.7" });
  expect(res.statusCode).toBe(403);
  expect(res.body).not.toContain("239.");
  expect(channels.findMany).not.toHaveBeenCalled();
});

it("anonymous POST is 401 and never reaches the handler", async () => {
  const { app } = await setup();
  const res = await app.inject({ method: "POST", url, payload: body });
  expect(res.statusCode).toBe(401);
  expect(channels.create).not.toHaveBeenCalled();
});

const m3u = ['#EXTINF:-1 tvg-chno="1",One', "udp://@239.1.1.1:1234", '#EXTINF:-1 tvg-chno="2" tvg-id="two",Two', "udp://@239.1.1.2:1234", "http://x/y"].join("\n");
const txUpdate = vi.fn();
const importDb = () => {
  channels.findMany.mockResolvedValue([{ number: 2 }]);
  return { iptvChannel: { ...channels, update: txUpdate }, $transaction: async (fn: (tx: unknown) => unknown) => fn({ iptvChannel: { create: channels.create, update: txUpdate } }) };
};
async function importApp() {
  const { app, tokenFor } = await buildTestApp((a) => registerIptvRoutes(a, importDb() as unknown as PrismaClient, { ...noHealth, refreshTargets }));
  return { app, h: { ...bearer((await tokenFor("CONTENT_EDITOR")).token), "content-type": "text/plain" } };
}

it("import apply=0 previews and writes nothing", async () => {
  const { app, h } = await importApp();
  const res = await app.inject({ method: "POST", url: "/api/admin/iptv/import?apply=0", headers: h, payload: m3u });
  expect(res.statusCode).toBe(200);
  const json = res.json();
  expect(json.create.map((r: { number: number }) => r.number)).toEqual([1]);
  expect(json.update.map((r: { number: number }) => r.number)).toEqual([2]);
  expect(json.rejected).toHaveLength(1);
  expect(channels.create).not.toHaveBeenCalled();
  expect(txUpdate).not.toHaveBeenCalled();
  expect(refreshTargets).not.toHaveBeenCalled();
});

it("import apply=1 creates inactive, updates keeping isActive and bumping version", async () => {
  const { app, h } = await importApp();
  const res = await app.inject({ method: "POST", url: "/api/admin/iptv/import?apply=1", headers: h, payload: m3u });
  expect(res.statusCode).toBe(200);
  expect(channels.create.mock.calls[0][0].data).toMatchObject({ number: 1, isActive: false });
  const upd = txUpdate.mock.calls[0][0];
  expect(upd.where).toEqual({ number: 2 });
  expect(upd.data.version).toEqual({ increment: 1 });
  expect(upd.data).not.toHaveProperty("isActive");
  expect(upd.data).not.toHaveProperty("backupSource");
  expect(txUpdate).toHaveBeenCalledTimes(1);
  expect(channels.deleteMany).not.toHaveBeenCalled();
  expect(refreshTargets).toHaveBeenCalled();
});

it("import clears a backup that the new primary now equals", async () => {
  const { app, h } = await importApp();
  channels.findMany.mockResolvedValue([{ number: 2, backupSource: "udp://239.1.1.2:1234" }]);
  await app.inject({ method: "POST", url: "/api/admin/iptv/import?apply=1", headers: h, payload: m3u });
  expect(txUpdate.mock.calls[0][0].data).toMatchObject({ source: "udp://239.1.1.2:1234", backupSource: null });
});

it("import accepts application/x-mpegurl", async () => {
  const { app, h } = await importApp();
  const res = await app.inject({ method: "POST", url: "/api/admin/iptv/import", headers: { ...h, "content-type": "application/x-mpegurl" }, payload: m3u });
  expect(res.statusCode).toBe(200);
  expect(res.json().create).toHaveLength(1);
});

it("import apply=1 is 409 when a channel vanished since the preview", async () => {
  const { app, h } = await importApp();
  txUpdate.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("gone", { code: "P2025", clientVersion: "x" }));
  const res = await app.inject({ method: "POST", url: "/api/admin/iptv/import?apply=1", headers: h, payload: m3u });
  expect(res.statusCode).toBe(409);
  expect(res.json().message).toBe("The lineup changed during the import. Preview it again.");
});

it("import over 1 MB is 413", async () => {
  const { app, h } = await importApp();
  const res = await app.inject({ method: "POST", url: "/api/admin/iptv/import", headers: h, payload: "#".repeat(1_048_577) });
  expect(res.statusCode).toBe(413);
});

it("admin list rows say where each channel plays", async () => {
  const { app, h } = await setup();
  channels.findMany.mockResolvedValue([{ id: "c1", number: 1, name: "A", kind: "TV", source: "udp://239.1.1.5:1234", backupSource: null, isActive: true }]);
  const res = await app.inject({ method: "GET", url, headers: h });
  expect(res.json().channels[0].playsOn).toBe("unchecked");
});

it("admin lineup reports the streaming status, or null when the service doesn't answer", async () => {
  channels.findMany.mockResolvedValue([]);
  const build = async (status: () => Promise<unknown>) => {
    const { app, tokenFor } = await buildTestApp((a) =>
      registerIptvRoutes(a, { iptvChannel: channels, siteConfig: { findUnique: async () => ({ payload: { maxChannels: 24 } }) } } as unknown as PrismaClient, noHealth, { status, viewers: () => 3 } as never));
    return app.inject({ method: "GET", url, headers: bearer((await tokenFor("CONTENT_EDITOR")).token) });
  };
  expect((await build(async () => ({ running: 2, max: 16, channels: [{ id: "x" }] }))).json().streaming).toEqual({ running: 2, max: 24, viewers: 3 }); // max is the console setting, not the service's last PUT
  expect((await build(async () => { throw new Error("down"); })).json().streaming).toBeNull();
  expect((await build(async () => null)).json().streaming).toBeNull();
});

it("joins live protection by channel and configured source, keeping worker details private", async () => {
  const a = { ...body, source:"udp://239.1.1.5:1234", backupSource:"udp://239.1.1.6:1234" };
  channels.findMany.mockResolvedValue(["a","b","c","d"].map(id => ({ ...a, id })));
  const protection = { standby:"recovering", switches:1, restarts:2 };
  const feed = { id:"a", state:"ready", source:a.backupSource, protection:{ ...protection, private:"test-secret" } };
  const status = async () => ({ running:3, max:4, channels:[
    { ...feed, id:"b", source:"obsolete" }, feed, { ...feed, id:"c", state:"failed" },
    { ...feed, id:"d", protection:{ ...protection, switches:-1 } }
  ] });
  const { app, tokenFor } = await buildTestApp(a => registerIptvRoutes(a,
    { iptvChannel:channels, siteConfig:{findUnique:async () => null} } as unknown as PrismaClient, noHealth, { status }));
  const res = await app.inject({ method:"GET", url, headers:bearer((await tokenFor("CONTENT_EDITOR")).token) });
  expect(res.statusCode).toBe(200);
  expect(res.json().channels.map((c:any) => c.protection)).toEqual([
    { ...protection, serving:"backup" }, undefined, undefined, undefined
  ]);
  expect(res.body).not.toContain("test-secret");
});

it("the admin list carries conversion status, and copes with an old-shape status", async () => {
  channels.findMany.mockResolvedValue([]);
  const build = async (st: unknown) => {
    const { app, tokenFor } = await buildTestApp((a) =>
      registerIptvRoutes(a, { iptvChannel: channels, siteConfig: { findUnique: async () => null } } as unknown as PrismaClient, noHealth, { status: async () => st, viewers: () => 3 } as never));
    return (await app.inject({ method: "GET", url, headers: bearer((await tokenFor("CONTENT_EDITOR")).token) })).json().streaming;
  };
  expect(await build({ running: 3, max: 16, converting: 1, maxConversions: 8, encoder: "hardware", autoMaxConversions: 8 })).toEqual({ running: 3, max: 16, viewers: 3, converting: 1, maxConversions: 8, encoder: "hardware", autoMaxConversions: 8 });
  expect(await build({ running: 3, max: 16, converting: 2, maxConversions: 2, encoder: "software", encoderReason: "why" })).toMatchObject({ encoderReason: "why" });
  const old = await build({ running: 2, max: 16 });
  expect(old).toEqual({ running: 2, max: 16, viewers: 3 });
  expect(old.converting).toBeUndefined();
});

it("a new channel defaults convert to true; update can turn it off", async () => {
  const { app, h } = await setup();
  channels.create.mockImplementation(async ({ data }) => ({ id: "c1", version: 1, ...data }));
  await app.inject({ method: "POST", url, headers: h, payload: body });
  expect(channels.create.mock.calls[0][0].data.convert).toBe(true);
  channels.updateMany.mockResolvedValue({ count: 1 });
  await app.inject({ method: "PUT", url: `${url}/c1`, headers: h, payload: { ...body, version: 1, convert: false } });
  expect(channels.updateMany.mock.calls[0][0].data.convert).toBe(false);
});

it("the admin list reports all-converted, and off when the cap is 0", async () => {
  const row = { id: "c1", number: 1, name: "A", kind: "TV", source: "udp://239.1.1.5:1234", backupSource: null, isActive: true, convert: true };
  channels.findMany.mockResolvedValue([row]);
  const seen: boolean[] = [];
  const build = async (payload: unknown) => {
    const health = { ...noHealth, outsideLg: (c: { convert: boolean }) => { seen.push(c.convert); return { playsOn: c.convert ? "all-converted" : "lg-only-mpeg2-off", order: [], aac: () => false, convert: () => c.convert }; } };
    const { app, tokenFor } = await buildTestApp((a) =>
      registerIptvRoutes(a, { iptvChannel: channels, siteConfig: { findUnique: async () => ({ payload }) } } as unknown as PrismaClient, health as never));
    return (await app.inject({ method: "GET", url, headers: bearer((await tokenFor("CONTENT_EDITOR")).token) })).json().channels[0].playsOn;
  };
  expect(await build({})).toBe("all-converted");
  expect(await build({ maxConversions: 0 })).toBe("lg-only-mpeg2-off");
  expect(seen).toEqual([true, false]);
});

it("a PUT without convert leaves the stored value alone", async () => {
  const { app, h } = await setup();
  channels.updateMany.mockResolvedValue({ count: 1 });
  await app.inject({ method: "PUT", url: `${url}/c1`, headers: h, payload: { ...body, version: 1 } });
  expect(channels.updateMany.mock.calls[0][0].data.convert).toBeUndefined();
});

it("only directs a live switch with recent, opposite probe readings on a working interface", async () => {
  const checkedAt = new Date().toISOString();
  const primary = { status: "unhealthy" as const, checkedAt };
  const backup = { status: "healthy" as const, checkedAt };
  let found = true;
  const { app } = await buildTestApp(a => registerIptvRoutes(a, { iptvChannel: channels, siteConfig: { findUnique: async () => null } } as unknown as PrismaClient,
    { ...noHealth, interfaceFound: () => found, view: () => ({ primary, backup, preferred: "backup" }) }));
  channels.findMany.mockResolvedValue([{ ...body, id: "c1", backupSource: "udp://239.1.1.6:1234" }]);
  const read = async () => (await app.inject({ url: "/api/iptv/channels" })).json()[0];
  expect((await read()).switchTo).toBe("backup");
  found = false;
  expect((await read()).switchTo).toBeUndefined();
  found = true;
  backup.checkedAt = new Date(Date.now() - 10 * 60000).toISOString();
  expect((await read()).switchTo).toBeUndefined();
  backup.checkedAt = checkedAt;
  primary.checkedAt = new Date(Date.now() + 60000).toISOString();
  expect((await read()).switchTo).toBeUndefined();
});
