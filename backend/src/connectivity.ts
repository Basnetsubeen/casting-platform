import { type PrismaClient, type Prisma } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAnyPermission, requirePermission } from "./auth.js";
import { DEFAULT_PORTAL_SETTINGS, generateCode } from "./wifi.js";

const endpoint = "/api/wifi/connectivity";
const bucket = "event-bandwidth";
const budget = z
  .object({ down: z.number().int().min(1).max(100000), up: z.number().int().min(1).max(100000) })
  .strict();
const event = z
  .object({
    planId: z.string().min(1).max(100),
    name: z.string().trim().min(1).max(80),
    seats: z.number().int().min(1).max(500),
    start: z.string().datetime(),
    end: z.string().datetime(),
  })
  .strict();
type Load = { start: number; end: number; down: number; up: number };

// Half-open windows. Adjacent functions never count twice. Peaks may occur at different times.
export function peak(loads: Load[]) {
  const changes = new Map<number, { down: number; up: number }>();
  for (const row of loads) {
    if (row.start >= row.end) continue;
    for (const [t, k] of [
      [row.start, 1],
      [row.end, -1],
    ]) {
      const v = changes.get(t) ?? { down: 0, up: 0 };
      changes.set(t, { down: v.down + k * row.down, up: v.up + k * row.up });
    }
  }
  let down = 0,
    up = 0,
    maxDown = 0,
    maxUp = 0;
  for (const [, v] of [...changes].sort(([a], [b]) => a - b)) {
    down += v.down;
    up += v.up;
    maxDown = Math.max(maxDown, down);
    maxUp = Math.max(maxUp, up);
  }
  return { down: maxDown, up: maxUp };
}

async function settings(db: Prisma.TransactionClient) {
  const rows = await db.siteConfig.findMany({ where: { id: { in: [bucket, "portal"] } } });
  const read = (id: string) => rows.find((r) => r.id === id)?.payload;
  const portal = read("portal") as { methodCode?: boolean } | undefined;
  return {
    budget: budget.safeParse(read(bucket)).data ?? null,
    codes: portal?.methodCode ?? DEFAULT_PORTAL_SETTINGS.methodCode,
  };
}

export function registerConnectivity(app: FastifyInstance, db: PrismaClient) {
  const read = { preHandler: requireAnyPermission("guests.manage", "network.manage") };
  app.get(endpoint, read, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const range = z
      .object({ days: z.enum(["7", "14", "30", "90"]).default("14") })
      .strict()
      .safeParse(req.query);
    if (!range.success) return reply.badRequest("Choose 7, 14, 30 or 90 days.");
    const days = Number(range.data.days),
      now = new Date(),
      day = 86400000;
    const start = new Date(Math.floor(+now / day) * day - (days - 1) * day);
    const [config, plans, live, casts, grouped, activity, events] = await Promise.all([
      settings(db),
      db.wifiPlan.findMany({
        where: { active: true },
        select: { id: true, name: true, downKbps: true, upKbps: true },
        orderBy: { name: "asc" },
      }),
      db.wifiSession.count({ where: { endedAt: null, expiresAt: { gt: now } } }),
      db.castSession.count({ where: { status: "ACTIVE", expiresAt: { gt: now } } }),
      db.$queryRaw<{ day: string; terms: number; rooms: number; passes: number; events: number }[]>`
        SELECT to_char(s."startedAt",'YYYY-MM-DD') AS "day",
        count(*) FILTER (WHERE s.method='TERMS')::int terms,
        count(*) FILTER (WHERE c."roomNumber" IS NOT NULL)::int rooms,
        count(*) FILTER (WHERE s.method='CODE' AND c."roomNumber" IS NULL AND c.kind IS DISTINCT FROM 'SHARED')::int passes,
        count(*) FILTER (WHERE c.kind='SHARED')::int events
        FROM "WifiSession" s LEFT JOIN "WifiCode" c ON c.id=s."codeId"
        WHERE s."startedAt" >= ${start} AND s."startedAt" <= ${now} GROUP BY 1`,
      db.$queryRaw<{ day: string; starts: number; reach: number; short: number }[]>`
        SELECT to_char("createdAt",'YYYY-MM-DD') AS "day",count(*)::int starts,count(DISTINCT "roomId")::int reach,
        count(*) FILTER (WHERE "endedAt" IS NOT NULL AND "endedAt" < "createdAt"+ interval '30 seconds')::int short
        FROM "CastSession" WHERE "createdAt" >= ${start} AND "createdAt" <= ${now} GROUP BY 1`,
      db.wifiCode.findMany({
        where: { kind: "SHARED", revokedAt: null, validUntil: { gt: now } },
        select: { validFrom: true, validUntil: true, maxDevices: true, planId: true, note: true },
        orderBy: { validUntil: "asc" },
        take: 11,
      }),
    ]);
    const series = Array.from({ length: days }, (_, i) => {
      const date = new Date(+start + i * day).toISOString().slice(0, 10);
      return {
        day: date,
        terms: 0,
        rooms: 0,
        passes: 0,
        events: 0,
        starts: 0,
        reach: 0,
        short: 0,
        ...grouped.find((g) => g.day === date),
        ...activity.find((g) => g.day === date),
      };
    });
    return {
      ...config,
      plans,
      live,
      casts,
      series,
      asOf: now,
      more: events.length > 10,
      events: events.slice(0, 10),
    };
  });
  app.put(endpoint + "/budget", { preHandler: requirePermission("network.manage") }, async (req, reply) => {
    const value = budget.safeParse(req.body);
    if (!value.success) return reply.badRequest("Use whole Mbps from 1 to 100000.");
    await db.siteConfig.upsert({
      where: { id: bucket },
      create: { id: bucket, payload: value.data },
      update: { payload: value.data },
    });
    return value.data;
  });
  for (const action of ["preview", "reserve"]) {
    const guard = action === "preview" ? read : { preHandler: requirePermission("guests.manage") };
    app.post(endpoint + "/" + action, guard, async (req, reply) => {
      reply.header("cache-control", "no-store");
      const parsed = event.safeParse(req.body);
      if (!parsed.success) return reply.badRequest("Check the name, dates, plan and device count.");
      const { planId, name, seats } = parsed.data,
        start = new Date(parsed.data.start),
        end = new Date(parsed.data.end);
      if (+start < Date.now() - 60000 || end <= start || +end - +start > 31 * 86400000)
        return reply.badRequest("Choose a future event lasting up to 31 days.");
      try {
        const result = await db.$transaction(
          async (tx) => {
            const cfg = await settings(tx);
            const plans = new Map((await tx.wifiPlan.findMany({ where: { active: true } })).map((p) => [p.id, p]));
            const plan = plans.get(planId);
            if (!plan || !cfg.budget || !cfg.codes) return null;
            const overlapping = await tx.wifiCode.findMany({
              where: {
                kind: "SHARED",
                revokedAt: null,
                validUntil: { gt: start },
                OR: [{ validFrom: null }, { validFrom: { lt: end } }],
              },
              select: {
                validFrom: true,
                validUntil: true,
                planId: true,
                maxDevices: true,
                downKbps: true,
                upKbps: true,
              },
            });
            const loads = overlapping.flatMap((c) => {
              const p = plans.get(c.planId);
              if (!p) return [];
              const count = c.maxDevices ?? p.maxDevices;
              return [
                {
                  start: Math.max(+(c.validFrom ?? start), +start),
                  end: Math.min(+c.validUntil!, +end),
                  down: count * (c.downKbps ?? p.downKbps),
                  up: count * (c.upKbps ?? p.upKbps),
                },
              ];
            });
            const existing = peak(loads);
            const limit = Math.max(
              0,
              Math.min(
                500,
                Math.floor((cfg.budget.down * 1000 - existing.down) / plan.downKbps),
                Math.floor((cfg.budget.up * 1000 - existing.up) / plan.upKbps),
              ),
            );
            const forecast = {
              limit,
              overlap: loads.length,
              down: (existing.down + seats * plan.downKbps) / 1000,
              up: (existing.up + seats * plan.upKbps) / 1000,
              budget: cfg.budget,
            };
            if (action === "preview" || seats > limit) return forecast;
            const created = await tx.wifiCode.create({
              data: {
                code: generateCode(),
                planId,
                kind: "SHARED",
                note: name,
                createdBy: req.account!.username,
                downKbps: plan.downKbps,
                upKbps: plan.upKbps,
                maxDevices: seats,
                validFrom: start,
                validUntil: end,
              },
              select: { id: true, code: true },
            });
            await tx.auditEvent.create({
              data: {
                username: req.account!.username,
                method: "RESERVE",
                route: endpoint,
                target: JSON.stringify({ id: created.id, planId, start, end, seats }),
                status: 201,
              },
            });
            return { ...forecast, code: created.code };
          },
          { isolationLevel: "Serializable" },
        );
        if (!result) return reply.conflict("Set an event budget, enable code sign-in and choose an active plan.");
        if (action === "reserve" && !("code" in result))
          return reply.conflict("Capacity changed or exceeded. Preview again.");
        return reply.code(action === "reserve" ? 201 : 200).send(result);
      } catch (e) {
        if (["P2034", "P2002"].includes((e as { code: string }).code))
          return reply.conflict("Another booking was made. Preview again.");
        throw e;
      }
    });
  }
}
