import { timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { countOpened } from "./campaigns.js";
import { roomTvFor } from "./guest-services/token.js";
import { TILE_TYPES } from "./tv/schema.js";

const tiles = z.object({ feature: z.enum(TILE_TYPES), campaign: z.string().min(1).max(80).optional() }).strict();
export const applications = [
  "YouTube",
  "Netflix",
  "Prime Video",
  "Disney+",
  "Spotify",
  "Apple TV",
  "Mirroring",
  "Other",
] as const;
const playback = z
  .object({
    guestSessionId: z.string().regex(/^[\w-]{16}$/),
    application: z.enum(applications),
  })
  .strict();
const day = 86400000;
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
function key(ms: number) {
  return "tv-usage:" + (Math.floor(ms / day) % 32);
}

// One rotating aggregate per UTC day. Concurrent reports increment in PostgreSQL.
// No guest, TV, session, title or URL is written to the usage counters.
export async function recordLaunch(db: PrismaClient, feature: string, now = Date.now()) {
  const date = dateOf(now);
  await db.$executeRaw`
    INSERT INTO "SiteConfig" ("id","payload","updatedAt")
    VALUES (${key(now)},jsonb_build_object('day',${date}::text,${feature}::text,1),now())
    ON CONFLICT ("id") DO UPDATE SET "updatedAt"=now(), "payload"=
      CASE WHEN "SiteConfig"."payload"->>'day'=${date}
        THEN "SiteConfig"."payload" || jsonb_build_object(${feature}::text,coalesce(("SiteConfig"."payload"->>${feature}::text)::bigint,0)+1)
        ELSE excluded."payload" END
      WHERE "SiteConfig"."payload"->>'day'<=${date}`;
}
/** Casting sessions and usage counters for the last `days` UTC days, today included. */
export async function castUsage(db: PrismaClient, days: number, now: number) {
  const start = Math.floor(now / day) * day - (days - 1) * day;
  const stamps = Array.from({ length: days }, (_, i) => start + i * day);
  const [buckets, casts] = await Promise.all([
    db.siteConfig.findMany({ where: { id: { in: stamps.map(key) } }, select: { payload: true } }),
    db.$queryRaw<{ date: string; starts: number; rooms: number }[]>`
        SELECT to_char("createdAt",'YYYY-MM-DD') AS date, count(*)::int AS starts, count(distinct "roomId")::int AS rooms
        FROM "CastSession" WHERE "createdAt">=${new Date(start)} AND "createdAt"<=${new Date(now)}
        GROUP BY 1`,
  ]);
  const counts = buckets.map((b) => b.payload as Record<string, string | number>);
  return stamps.map((ms) => {
    const date = dateOf(ms);
    const { day: _, ...features } = counts.find((b) => b.day === date) ?? {};
    const row = casts.find((c) => c.date === date);
    return { date, starts: row?.starts ?? 0, rooms: row?.rooms ?? 0, features };
  });
}
export function registerCastingInsights(
  app: FastifyInstance,
  db: PrismaClient,
  secret = process.env.CAST_APP_REPORT_TOKEN,
) {
  const configured = !!secret && secret.length >= 32;
  app.post("/api/tv/launch", { bodyLimit: 512 }, async (req, reply) => {
    const parsed = tiles.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Unknown TV feature");
    const paired = await roomTvFor(db, req);
    if (!paired?.room.isActive) return reply.unauthorized();
    await recordLaunch(db, parsed.data.feature);
    if (parsed.data.campaign) await countOpened(db, parsed.data.campaign, paired.room.stayId);
    return reply.code(204).send();
  });
  // Optional trusted broker event. Never accept app identity from a guest or infer it from traffic.
  app.post("/api/casting/app-start", { bodyLimit: 512 }, async (req, reply) => {
    const supplied = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from("Bearer " + secret);
    if (!configured || supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
      return reply.unauthorized();
    const input = playback.safeParse(req.body);
    if (!input.success) return reply.badRequest("Invalid app report");
    const active = await db.castSession.findFirst({
      where: {
        guestSessionId: input.data.guestSessionId,
        status: "ACTIVE",
        endedAt: null,
        expiresAt: { gt: new Date() },
        room: { isActive: true },
      },
      select: { id: true },
    });
    if (!active) return reply.conflict("Session unavailable");
    app.experience?.finish("launch",input.data.guestSessionId);
    await recordLaunch(db, "app/" + input.data.application);
    return reply.code(204).send();
  });
  app.get(
    "/api/ops/casting-insights",
    { preHandler: requirePermission("system.view") },
    async (req, reply) => {
      const q = z.object({ days: z.enum(["7", "14", "30"]).default("7") }).safeParse(req.query);
      if (!q.success) return reply.badRequest("Choose 7, 14 or 30 days");
      const now = Date.now();
      const [series, devices] = await Promise.all([
        castUsage(db, Number(q.data.days), now),
        db.roomTv.findMany({
          where: { room: { isActive: true }, tokenHash: { not: null } },
          select: { label: true, lastSeen: true, room: { select: { roomNumber: true } } },
          orderBy: [{ room: { roomNumber: "asc" } }, { label: "asc" }],
        }),
      ]);
      reply.header("Cache-Control", "private, no-store");
      return {
        series,
        brokerConfigured: configured,
        asOf: new Date(now),
        devices: devices.map((d) => ({
          room: d.room.roomNumber,
          label: d.label,
          seen: d.lastSeen,
          status: !d.lastSeen ? "Unknown" : now - d.lastSeen.getTime() > 300000 ? "Overdue" : "Reporting",
        })),
      };
    },
  );
}
