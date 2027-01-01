import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerMetrics } from "../src/alerts/telemetry.js";
import { fleetMetrics } from "../src/fleet/metrics.js";
import { auditDays } from "../src/record-keeping.js";

const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("lets Prometheus read every hotel from the hub, with its own credential", async () => {
  expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
  const db = new PrismaClient({ datasourceUrl: url }), tag = "met" + Date.now().toString(36), key = "k".repeat(40), now = Date.now();
  const app = Fastify();
  const hotel = (id: string, more: object) => db.fleetHotel.create({ data: { id: tag + id, name: `The "Grand" \\ ${id}`, region: "APAC", keyHash: tag + id, received: new Date(now - 30_000), healthScore: 91, devices: 40, faults: 2, serviceChecks: ["gateway:up", "iptv-hls:warning"], ...more } });
  try {
    await hotel("-a", {}); await hotel("-b", { received: new Date(now - 600_000) }); await hotel("-sim", { healthSimulated: true }); await hotel("-new", { received: null });
    await db.fleetCopy.create({ data: { id: crypto.randomUUID(), hotelId: tag + "-a", object: tag, sha256: "a".repeat(64), size: 5n, key: "b".repeat(16), taken: new Date(now - 3600_000) } as never });
    registerMetrics(app, fleetMetrics(db), createHash("sha256").update(key).digest("hex"), "FLEET_SCRAPE_SHA256");
    expect((await app.inject("/metrics")).statusCode).toBe(401);
    expect((await app.inject({ url: "/metrics", headers: { authorization: "Bearer " + "x".repeat(40) } })).statusCode).toBe(401);
    const text = (await app.inject({ url: "/metrics", headers: { authorization: "Bearer " + key } })).body, mine = text.split("\n").filter((l) => l.includes(tag));
    expect(mine).toContain(`aurora_hotel_info{hotel="${tag}-a",name="The \\"Grand\\" \\\\ -a",region="APAC",brand=""} 1`);
    expect(mine).toContain(`aurora_hotel_up{hotel="${tag}-a"} 1`);
    expect(mine).toContain(`aurora_hotel_up{hotel="${tag}-b"} 0`);
    expect(mine).toContain(`aurora_hotel_health_score{hotel="${tag}-a"} 91`);
    expect(mine).toContain(`aurora_hotel_service_problem{hotel="${tag}-a",service="iptv-hls",state="warning"} 1`);
    expect(mine).toContain(`aurora_hotel_newest_copy_timestamp_seconds{hotel="${tag}-a"} ${Math.floor((now - 3600_000) / 1000)}`);
    // Old readings of an offline hotel never look current, and made-up hotels never appear.
    expect(mine.filter((l) => l.includes(tag + "-b")).map((l) => l.split("{")[0])).toEqual(["aurora_hotel_info", "aurora_hotel_up", "aurora_hotel_last_report_timestamp_seconds"]);
    expect(mine.some((l) => /-sim|-new/.test(l))).toBe(false);
  } finally { await db.fleetHotel.deleteMany({ where: { id: { startsWith: tag } } }); await app.close(); await db.$disconnect(); }
});

it("keeps the hub's own audit log for the chosen time", () => {
  expect(auditDays().staff).toBe(730);
  expect(auditDays("365").staff).toBe(365);
  for (const bad of ["1", "x", "99999"]) expect(() => auditDays(bad)).toThrow(/FLEET_AUDIT_DAYS/);
});
