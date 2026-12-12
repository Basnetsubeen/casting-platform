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
  expect(ok.json()).toEqual({ programmes: 1, guideChannels: 1 });
  const before = (await app.inject({ url: "/api/iptv/guide" })).json();
  expect(before.c1).toHaveLength(1);

  const cases: [string, number, string?][] = [
    [`<!DOCTYPE tv [<!ENTITY x "y">]>${good}`, 400, "The guide file can't contain a DOCTYPE."],
    [xml("20261212180000", "20261212190000 +0000"), 400, "Programme times need a UTC offset."],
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
