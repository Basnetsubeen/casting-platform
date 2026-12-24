import type { PrismaClient } from "@prisma/client";
import { beforeEach, expect, it } from "vitest";
import { buildTestApp, bearer } from "./helpers.js";
import { registerIptvGuide } from "../src/iptv/guide.js";

const now = Date.parse("2026-12-12T18:30:00Z");
const xml = (start: string, stop: string, ch = "bbc1.uk") => `<tv><programme start="${start}" stop="${stop}" channel="${ch}"><title>News</title></programme></tv>`;
const good = xml("20261212180000 +0000", "20261212190000 +0000");
type Row = { guideId: string; startsAt: Date; endsAt: Date; title: string; description: string | null };
let store: Row[];

const db = {
  siteConfig: { findUnique: async () => null },
  iptvChannel: { findMany: async () => [{ id: "c1", guideId: "bbc1.uk" }] },
  iptvGuideProgramme: {
    findMany: async () => store,
    deleteMany: async () => { store = []; },
    createMany: async ({ data }: { data: Row[] }) => { store.push(...data); },
  },
  $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
};

beforeEach(() => { store = []; });
async function setup() {
  const { app, tokenFor } = await buildTestApp((a) => registerIptvGuide(a, db as unknown as PrismaClient, () => now));
  return { app, h: { ...bearer((await tokenFor("CONTENT_EDITOR")).token), "content-type": "text/xml" } };
}

it("xmltv: refuses hostile input and keeps the old guide", async () => {
  const { app, h } = await setup();
  const put = (payload: string) => app.inject({ method: "PUT", url: "/api/admin/iptv/guide", headers: h, payload });
  const ok = await put(good);
  expect(ok.statusCode).toBe(200);
  expect(ok.json()).toEqual({ programmes: 1, guideChannels: 1, skipped: 0 });
  const before = (await app.inject({ url: "/api/iptv/guide" })).json();
  expect(before.c1).toHaveLength(1);

  const cases: [string, number, string?][] = [
    [`<!DOCTYPE tv [<!ENTITY x "y">]>${good}`, 400, "The guide file can't define its own DOCTYPE or entities."],
    [xml("20261212180000", "20261212190000 +0000"), 400, "Programme times need a UTC offset. (1 programme skipped.)"],
    [`<tv>${xml("20261212180000", "20261212190000 +0000").slice(4, -5).repeat(2)}</tv>`, 400, "Programme times need a UTC offset. (2 programmes skipped.)"],
    [xml("20261201180000 +0000", "20261201190000 +0000"), 400],
    [`<tv>${"x".repeat(8 * 1024 * 1024 + 1)}</tv>`, 413],
  ];
  for (const [payload, status, message] of cases) {
    const res = await put(payload);
    expect(res.statusCode).toBe(status);
    if (message) expect(res.json().message).toBe(message);
    expect((await app.inject({ url: "/api/iptv/guide" })).json()).toEqual(before);
  }
});

it("guide GET from guest Wi-Fi is 403", async () => {
  const { app } = await setup();
  const res = await app.inject({ url: "/api/iptv/guide", remoteAddress: "::ffff:10.10.20.7" });
  expect(res.statusCode).toBe(403);
  expect(res.json().message).toBe("Live TV isn't available on guest Wi-Fi.");
});

it("anonymous PUT is 401", async () => {
  const { app } = await setup();
  expect((await app.inject({ method: "PUT", url: "/api/admin/iptv/guide", headers: { "content-type": "text/xml" }, payload: good })).statusCode).toBe(401);
});

it("skips bad programmes on mapped channels only, counting just those", async () => {
  const { app, h } = await setup();
  const payload = `<tv>${good.slice(4, -5)}
    <programme start="20261212190000 +0000" stop="20261212190000 +0000" channel="bbc1.uk"><title>Zero</title></programme>
    <programme start="x" stop="y" channel="other"><title>Broken</title></programme></tv>`;
  const res = await app.inject({ method: "PUT", url: "/api/admin/iptv/guide", headers: h, payload });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ programmes: 1, guideChannels: 1, skipped: 1 });
});

it("applies the programme cap after filtering to mapped channels", async () => {
  const { app, h } = await setup();
  let body = "";
  for (let i = 0; i < 12_000; i++) {
    const m = String(i % 60).padStart(2, "0");
    const ch = i < 50 ? "bbc1.uk" : "other";
    body += `<programme start="2026121219${m}00 +0000" stop="2026121220${m}00 +0000" channel="${ch}${i < 50 ? "" : i}"><title>T</title></programme>`;
  }
  const res = await app.inject({ method: "PUT", url: "/api/admin/iptv/guide", headers: h, payload: `<tv>${body}</tv>` });
  expect(res.statusCode).toBe(200);
  expect(res.json().programmes).toBe(50);
});

it("keeps only the earliest 10,000 programmes over the cap", async () => {
  const { app, h } = await setup();
  const f = (ms: number) => new Date(ms).toISOString().replace(/\D/g, "").slice(0, 14);
  let body = "";
  for (let i = 10_499; i >= 0; i--) body += `<programme start="${f(now + i * 1000)} +0000" stop="${f(now + i * 1000 + 60_000)} +0000" channel="bbc1.uk"><title>T</title></programme>`;
  const res = await app.inject({ method: "PUT", url: "/api/admin/iptv/guide", headers: h, payload: `<tv>${body}</tv>` });
  expect(res.json().programmes).toBe(10_000);
  expect(store).toHaveLength(10_000);
  expect(Math.max(...store.map((r) => r.startsAt.getTime()))).toBe(now + 9_999 * 1000);
});

it("reads an ISO-8859-1 guide upload", async () => {
  const { app, h } = await setup();
  const payload = Buffer.from(`<?xml version="1.0" encoding="ISO-8859-1"?>${good.replace("News", "Météo")}`, "latin1");
  const res = await app.inject({ method: "PUT", url: "/api/admin/iptv/guide", headers: h, payload });
  expect(res.statusCode).toBe(200);
  expect(store[0].title).toBe("Météo");
});

it("home highlight picks the first scheduled TV station, excluding radio and private guide metadata", async () => {
  const { spotlight } = await import("../src/iptv/guide.js");
  const guide = { iptvGuideProgramme: {
    findMany: async () => [{ guideId: "one", title: "Hotel news", startsAt: new Date(now - 100), endsAt: new Date(now + 500) }],
    findFirst: async () => ({ title: "Sport" }),
  } } as unknown as PrismaClient;
  const result = await spotlight(guide, [
    { id: "radio", number: 1, name: "Radio", kind: "RADIO", guideId: "one" },
    { id: "city", number: 2, name: "News", kind: "TV", guideId: "one" },
  ], now);
  expect(result).toMatchObject({ channelId: "city", number: 2, name: "News", title: "Hotel news", next: "Sport" });
  expect(result).not.toHaveProperty("guideId");
  expect(await spotlight(guide, [], now)).toBeNull();
});
