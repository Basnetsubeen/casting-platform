import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publishGuide } from "../src/iptv/guide.js";
import { HlsClient } from "../src/iptv/hls-client.js";
import { registerIptvHls } from "../src/iptv/hls-routes.js";
import { noHealth, type ChannelHealth } from "../src/iptv/routes.js";
import { registerIptvSettings } from "../src/iptv/settings.js";
import { DEVICE_ROUTES } from "../src/shield.js";
import { bearer, buildTestApp } from "./helpers.js";

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL, MIN = 60_000, HOUR = 60 * MIN, TV = "10.20.0.5";

describe.skipIf(!url)("earlier programmes on PostgreSQL", () => {
  const db = new PrismaClient({ datasourceUrl: url });
  let now = Date.parse("2026-12-25T12:00:00Z"), told: any = null, kept = { from: now - 10 * HOUR, to: now };
  let checked = false;
  const asked: string[] = [];
  const host = createServer((req, res) => {
    let text = ""; req.on("data", (c) => (text += c)).on("end", () => {
      if (req.url === "/recording") { told = JSON.parse(text); res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ hours: told.hours, bytes: 5, maxBytes: 9, free: 7, channels: told.hours ? [{ id: "cu-1", ...kept, bytes: 5 }] : [], results: told.channels.map((c: any) => ({ id: c.id, result: "running" })) })); }
      asked.push(req.url!);
      res.setHeader("content-type", req.url!.includes("?") ? "application/vnd.apple.mpegurl" : "video/mp2t");
      res.end("body");
    });
  });
  const health: ChannelHealth = { ...noHealth, outsideLg: (c) => ({ playsOn: checked ? "all" : "unchecked", order: checked ? [c.source] : [], aac: () => true, convert: () => false }) };
  let app: any, it_: any, hls: ReturnType<typeof registerIptvHls>;
  const at = (hours: number) => new Date(now + hours * HOUR);
  const show = (title: string, from: number, to: number, guideId = "cu.one") => ({ guideId, title, description: null, startsAt: at(from), endsAt: at(to) });
  const get = async (path: string, ip = TV) => (await app.inject({ url: path, remoteAddress: ip }));
  const watch = (starts: Date, channelId = "cu-1") => app.inject({ method: "POST", url: "/api/iptv/watch", remoteAddress: TV, payload: { channelId, starts: starts.toISOString() } });
  const clean = async () => { await db.siteConfig.deleteMany({ where: { id: { in: ["iptv", "iptv-packages"] } } }); await db.iptvChannel.deleteMany({ where: { id: { startsWith: "cu-" } } }); await db.iptvGuideProgramme.deleteMany({ where: { guideId: { startsWith: "cu." } } }); };
  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    await clean();
    await new Promise<void>((r) => host.listen(0, "127.0.0.1", r));
    await db.iptvChannel.createMany({ data: [1, 2].map((n) => ({ id: "cu-" + n, number: 9200 + n, name: "CU " + n, kind: "TV" as const, source: "udp://239.7.7." + n + ":5000", guideId: n === 1 ? "cu.one" : "cu.two", isActive: true })) });
    const built = await buildTestApp((a) => { registerIptvSettings(a, db, health); hls = registerIptvHls(a, db, health, new HlsClient({ socketPath: "", url: `http://127.0.0.1:${(host.address() as AddressInfo).port}` }), { now: () => now }); });
    app = built.app; it_ = bearer((await built.tokenFor("IT_TECHNICIAN")).token);
  });
  afterAll(async () => { await clean(); await app?.close(); host.close(); await db.$disconnect(); });

  it("keeps finished programmes when a new guide arrives, and drops them after three days", async () => {
    await db.iptvGuideProgramme.createMany({ data: [show("Too old", -80, -75), show("Breakfast", -6, -4), show("Film", -4, -2), show("Long one", -2, 0.5), show("Replaced", 1, 2)] });
    const rows = [show("Long one, longer", -2, 1), show("Evening", 1, 3)];
    await db.$transaction((tx) => publishGuide(tx, { rows, invalid: [] }, now, false));
    expect((await db.iptvGuideProgramme.findMany({ where: { guideId: "cu.one" }, orderBy: { startsAt: "asc" } })).map((p) => p.title)).toEqual(["Breakfast", "Film", "Long one, longer", "Evening"]);
  });
  it("asks for the chosen channels only once the hotel turns it on", async () => {
    const put = (payload: object) => app.inject({ method: "PUT", url: "/api/admin/iptv/settings", headers: it_, payload });
    expect((await put({ catchupHours: 7 })).statusCode).toBe(400);
    expect((await put({ catchupGb: 1 })).statusCode).toBe(400);
    expect((await put({ catchupHours: 24, catchupGb: 300, catchupChannels: ["cu-1", "cu-1"] })).json()).toMatchObject({ catchupHours: 24, catchupChannels: ["cu-1"] });
    expect((await get("/api/iptv/hls/earlier?channel=cu-1")).json()).toEqual([]);
    await hls.catchUp.tick();
    expect(told).toMatchObject({ hours: 24, channels: [] });
    expect((await app.inject({ url: "/api/admin/iptv/recordings", headers: it_ })).json().channels[0].state).toBe("unchecked");
    checked = true;
    await hls.catchUp.tick();
    expect(told).toMatchObject({ hours: 24, maxGb: 300, channels: [{ id: "cu-1", sources: [{ url: "udp://239.7.7.1:5000", video: "copy" }] }] });
    const page = await app.inject({ url: "/api/admin/iptv/recordings", headers: it_ });
    expect(page.json()).toMatchObject({ hours: 24, answering: true, channels: [{ name: "CU 1", state: "recording" }] });
    expect(page.body).not.toContain("239.");
  });
  it("offers what is on disk, the programme on air included, and nothing else", async () => {
    expect((await get("/api/iptv/hls/earlier?channel=cu-1")).json().map((p: any) => p.title)).toEqual(["Long one, longer", "Film", "Breakfast"]);
    expect((await get("/api/iptv/hls/earlier?channel=cu-2")).json()).toEqual([]);
    expect(DEVICE_ROUTES.has("GET /api/iptv/hls/earlier")).toBe(true); // or every TV is refused
    kept = { from: now - 5 * HOUR, to: now };
    await hls.catchUp.tick();
    expect((await get("/api/iptv/hls/earlier?channel=cu-1")).json()).toHaveLength(2);
  });
  it("opens one programme for one device, with a little before and after", async () => {
    const opened = await watch(at(-4));
    expect(opened.statusCode, opened.body).toBe(200);
    const { url: list } = opened.json();
    expect((await get(list)).statusCode).toBe(200);
    expect(asked.at(-1)).toBe(`/channels/cu-1/past?from=${+at(-4) - MIN}&to=${+at(-2) + 3 * MIN}`);
    const piece = (when: number) => list.replace("index.m3u8", `${when}-10000-c.ts`);
    expect((await get(piece(+at(-3)))).statusCode).toBe(200);
    expect(asked.at(-1)).toBe(`/channels/cu-1/past/${+at(-3)}-10000-c.ts`);
    expect((await get(piece(+at(-1)))).statusCode).toBe(404); // the next programme
    expect((await get(list.replace("index.m3u8", "seg1.ts"))).statusCode).toBe(404); // live
    expect((await get(list, "10.20.0.6")).statusCode).toBe(403);
    expect((await watch(at(-6))).statusCode).toBe(404); // no longer on disk
    expect((await watch(at(-4), "cu-2")).statusCode).toBe(404);
  });
  it("offers nothing when the recorder has stopped answering", async () => {
    now += 3 * MIN;
    expect((await get("/api/iptv/hls/earlier?channel=cu-1")).json()).toEqual([]);
    expect((await app.inject({ url: "/api/admin/iptv/recordings", headers: it_ })).json()).toMatchObject({ answering: false, channels: [{ state: "unknown" }] });
  });
});
