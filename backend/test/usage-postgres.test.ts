import { it, expect } from "vitest";
import { PrismaClient } from "@prisma/client";
import { buildTestApp, bearer } from "./helpers.js";
import { registerCastingInsights, recordLaunch } from "../src/casting-insights.js";

// Exercise the actual JSONB counter under contention in a disposable test database.
const url = process.env.CAST_USAGE_TEST_URL;
it.skipIf(!url)("keeps simultaneous launches and expires old UTC buckets", async () => {
  if (!url || new URL(url).hostname !== "127.0.0.1" || !new URL(url).pathname.endsWith("_test"))
    throw Error("Local disposable database required");
  const db = new PrismaClient({ datasourceUrl: url });
  const { app, tokenFor } = await buildTestApp((app) => registerCastingInsights(app, db));
  try {
    const now = Date.now();
    await recordLaunch(db, "cast", now - 32 * 86400000);
    await Promise.all(Array.from({ length: 40 }, (_, i) => recordLaunch(db, i % 2 ? "iptv" : "cast", now)));
    const res = await app.inject({
      url: "/api/ops/casting-insights?days=30",
      headers: bearer((await tokenFor("VIEWER")).token),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().series).toHaveLength(30);
    expect(res.json().series.at(-1).features).toEqual({ cast: 20, iptv: 20 });
  } finally {
    await app.close();
    await db.$disconnect();
  }
});
