import { createHash, randomBytes } from "node:crypto";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { Telemetry, registerMetrics } from "../src/alerts/telemetry.js";
import { registerMonitor } from "../src/alerts/monitor.js";
import type { Reading, Snapshot } from "../src/alerts/checks.js";
import { bearer, buildTestApp } from "./helpers.js";

const sample = (state: Reading["state"]): Snapshot => ({
  recovery: "active", services: [
    { id: "casting-proxy", name: "Private name", state, detail: "Private detail" },
    { id: 'private"\nother_field 1', name: "Unused", state: "down", detail: "Private" },
  ],
  feeds: { primary: 8, standbyLost: 1, backup: 0, down: 1, unchecked: 0 },
  conditions: [], skipped: [], events: [],
});

it("keeps the worst reading each minute, including gaps, expiry and clock resets", () => {
  const data = new Telemetry();
  const now = 120 * 60_000;
  data.record(now, sample("down"));
  data.record(now + 30000, sample("up"));
  data.record(now + 120000, sample("warning"));
  const series = data.trends(now + 120000).series;
  expect(Object.keys(series)).toEqual(["casting-proxy"]);
  expect(series["casting-proxy"]).toHaveLength(60);
  expect(series["casting-proxy"].slice(-3)).toEqual(["down", null, "warning"]);
  data.record(now + 3600000, sample("up"));
  expect(data.trends(now + 3600000).series["casting-proxy"]).not.toContain("down");
  data.record(now, sample("unknown"));
  expect(data.trends(now).series["casting-proxy"].filter(Boolean)).toEqual(["unknown"]);
});

it("keeps scraping disabled without a valid digest", async () => {
  for (const hash of [undefined, "invalid"]) {
    const app = Fastify();
    registerMetrics(app, new Telemetry(), hash);
    expect((await app.inject("/metrics")).statusCode).toBe(404);
    await app.close();
  }
});

it("only emits authenticated, bounded, non-identifying metrics and retires stale values", async () => {
  const app = Fastify();
  const data = new Telemetry();
  const key = randomBytes(32).toString("hex");
  registerMetrics(app, data, createHash("sha256").update(key).digest("hex"));
  for (const headers of [{}, bearer("x".repeat(64))])
    expect((await app.inject({url:"/metrics",headers})).statusCode).toBe(401);
  const scrape = () => app.inject({url:"/metrics",headers:bearer(key)});
  expect((await scrape()).body).toContain("casting_monitor_fresh 0");
  const now = Date.now();
  data.record(now, sample("up"));
  const r = await scrape();
  expect(r.statusCode).toBe(200);
  expect(r.headers["cache-control"]).toBe("no-store");
  expect(r.headers["content-type"]).toContain("text/plain");
  expect(r.body).not.toMatch(/private|other_field/i);
  expect(r.body).toContain('casting_service_state{service="casting-proxy",state="up"} 1');
  expect(r.body).toContain('casting_iptv_channels{status="standbyLost"} 1');
  for (const time of [now + 91000, now - 1000]) {
    const old = data.metrics(time);
    expect(old).toContain("casting_monitor_fresh 0");
    expect(old).not.toContain("casting_iptv_channels");
    expect(old).toContain('casting_service_state{service="casting-proxy",state="unknown"} 1');
  }
  await app.close();
});

it("only publishes samples after a successful alert transaction and protects trends by role", async () => {
  const alert = { findMany: async () => [], deleteMany: vi.fn() };
  const db = { alert, $executeRaw: vi.fn(), $transaction: vi.fn() };
  db.$transaction.mockRejectedValueOnce(new Error("offline")).mockImplementation(fn => fn(db));
  let monitor!: ReturnType<typeof registerMonitor>;
  const { app, tokenFor } = await buildTestApp(a => {
    monitor = registerMonitor(a, db as unknown as PrismaClient, async () => sample("up"));
  });
  const url = "/api/ops/monitor";
  expect((await app.inject({url, headers:bearer((await tokenFor("CONTENT_EDITOR")).token)})).statusCode).toBe(403);
  const headers = bearer((await tokenFor("VIEWER")).token);
  await monitor.tick();
  expect((await app.inject({url,headers})).json()).toMatchObject({ stale:true, trends:{ series:{} } });
  await monitor.tick();
  const result = (await app.inject({url,headers})).json();
  expect(result.trends.series["casting-proxy"].at(-1)).toBe("up");
  expect(result.feeds.primary).toBe(8);
  expect((await app.inject({url:url+"?brief=1",headers})).json()).not.toHaveProperty("trends");
  await app.close();
});
