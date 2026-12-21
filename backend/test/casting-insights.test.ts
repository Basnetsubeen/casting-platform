import { it, expect, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { Experience } from "../src/alerts/experience.js";
import { registerCastingInsights } from "../src/casting-insights.js";
import { castProgram } from "../src/cast-program.js";
import { buildTestApp, bearer } from "./helpers.js";

it("limits casting slides to bounded, typed media", () => {
  const slide = { url: "/media/files/one", type: "IMAGE", seconds: 5 };
  const parse = (slides: unknown[]) =>
    castProgram.safeParse({ heading: "Cast", format: "cinema", slides }).success;
  expect(parse([slide, { ...slide, type: "VIDEO", url: "https://example.test/c.mp4" }])).toBe(true);
  for (const url of [
    "http://example.test",
    "javascript:hello",
    "/media/files/../x",
    "https://user:pass@example.test",
    "data:x",
  ])
    expect(parse([{ ...slide, url }])).toBe(false);
  expect(parse(Array(17).fill(slide))).toBe(false);
  expect(parse([{ ...slide, seconds: 2 }])).toBe(false);
});

it("accepts only paired TV events and broker reports for active sessions", async () => {
  const inc = vi.fn(),
    secret = "s".repeat(48);
  const db = {
    roomTv: { findUnique: async () => ({ room: { isActive: true }, lastSeen: new Date() }) },
    castSession: { findFirst: vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ id: "session" }) },
    $executeRaw: inc,
  } as unknown as PrismaClient;
  const { app, tokenFor } = await buildTestApp((app) => registerCastingInsights(app, db, secret));
  const event = { method: "POST" as const, url: "/api/tv/launch", payload: { feature: "cast" } };
  expect((await app.inject(event)).statusCode).toBe(401);
  const headers = { "x-room-tv": "a".repeat(64) };
  expect(
    (await app.inject({ ...event, headers, payload: { feature: "cast", room: "123" } })).statusCode,
  ).toBe(400);
  expect((await app.inject({ ...event, headers })).statusCode).toBe(204);
  const report = {
    method: "POST" as const,
    url: "/api/casting/app-start",
    payload: { application: "YouTube", guestSessionId: "b".repeat(16) },
  };
  const x=app.experience=new Experience(Date.now,()=>true,undefined,true);
  x.begin("launch",report.payload.guestSessionId);
  const launches=()=>x.report({services:[],conditions:[],skipped:[],events:[],recovery:"active"}).paths.find(p=>p.id==="launch");
  expect((await app.inject(report)).statusCode).toBe(401);
  const send = () => app.inject({ ...report, headers: bearer(secret) });
  expect((await send()).statusCode).toBe(409);
  expect(launches()?.confirmed).toBe(0);
  expect((await send()).statusCode).toBe(204);
  expect(launches()?.confirmed).toBe(1);
  expect(inc).toHaveBeenCalledTimes(2);
  const url = "/api/ops/casting-insights";
  expect((await app.inject({ url })).statusCode).toBe(401);
  expect(
    (await app.inject({ url, headers: bearer((await tokenFor("CONTENT_EDITOR")).token) })).statusCode,
  ).toBe(403);
  await app.close();
});
