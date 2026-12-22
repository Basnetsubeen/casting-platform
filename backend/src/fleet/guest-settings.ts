import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { hotelId } from "./report.js";
import { hotelPlan, hotelRules, nextReport, reportContent } from "./guest-policy.js";
import { smtpTransport } from "./notifications.js";

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
const site = (req: FastifyRequest) => (req.params as { id: string }).id;
const save = z.strictObject({ version: z.number().int().min(0).max(2147483646), settings: hotelRules });
export function registerGuestSettings(app: FastifyInstance, db: PrismaClient, admin: Guard) {
  const path = "/api/fleet/guest-settings/:id";
  const guard = { preHandler: admin };
  app.get(path, guard, async (req, reply) => {
    const id = site(req);
    if (!hotelId.safeParse(id).success) return reply.notFound();
    const hotel = await db.fleetHotel.findUnique({
      where: { id },
      select: { name: true, keyHash: true, healthSimulated: true, healthReport: true },
    });
    if (!hotel?.keyHash) return reply.notFound("Hotel unavailable or revoked.");
    const [plan, recent, fleet, [source]] = await Promise.all([
      hotelPlan(db, id),
      db.$queryRaw`SELECT kind,state,updated,attempts,scheduled FROM "GuestDelivery" WHERE "hotelId"=${id} ORDER BY updated DESC LIMIT 12`,
      db.fleetPolicy.findUnique({ where: { id: "predictions" } }),
      db.$queryRaw<
        { sim: boolean }[]
      >`SELECT (bool_or(simulated) AND NOT bool_or(NOT simulated)) AS sim FROM "JourneyHour"
        WHERE "hotelId"=${id} AND hour>=${new Date(Date.now() - 8 * 86400000)}`,
    ]);
    const global = fleet?.settings as
      { enabled: boolean; email: string; delay: number; urgent: number } | undefined;
    return {
      ...plan,
      name: hotel.name,
      simulated:
        hotel.healthSimulated ||
        !!source.sim ||
        !!(hotel.healthReport as { journeys?: { simulated?: boolean } } | null)?.journeys?.simulated,
      smtpReady: smtpTransport.safeParse(process.env).success,
      recent,
      fleet: {
        enabled: global?.enabled ?? true,
        email: global?.email ?? "off",
        delay: global?.delay ?? 10,
        urgent: global?.urgent ?? 65,
      },
    };
  });
  app.get(path + "/preview", guard, async (req, reply) => {
    const id = site(req),
      q = z
        .strictObject({ frequency: z.enum(["daily", "weekly"]), source: z.enum(["live", "simulated"]) })
        .safeParse(req.query);
    if (!q.success) return reply.badRequest("Choose a report period and source.");
    if (
      !hotelId.safeParse(id).success ||
      !(await db.fleetHotel.count({ where: { id, keyHash: { not: null } } }))
    )
      return reply.notFound();
    return {
      text: await reportContent(
        db,
        id,
        q.data.source === "simulated",
        new Date(),
        q.data.frequency === "weekly",
      ),
    };
  });
  app.post(path, guard, async (req, reply) => {
    const id = site(req),
      body = save.safeParse(req.body);
    if (!hotelId.safeParse(id).success) return reply.notFound();
    if (!body.success) return reply.badRequest(body.error.issues[0].message);
    const { version, settings } = body.data;
    const actor = req.account!.username;
    const result = await db.$transaction(async (tx) => {
      const [hotel] = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "FleetHotel" WHERE id=${id} AND "keyHash" IS NOT NULL FOR UPDATE`;
      if (!hotel) return null;
      const previous = await hotelPlan(tx, id);
      if (previous.version !== version) return false;
      const next = await nextReport(tx, settings.report, new Date());
      await tx.$executeRaw`INSERT INTO "HotelGuestPolicy" ("hotelId",version,settings,actor,"nextReport")
       VALUES (${id},${version + 1},${JSON.stringify(settings)}::jsonb,${actor},${next})
       ON CONFLICT ("hotelId") DO UPDATE SET version=excluded.version,settings=excluded.settings,actor=excluded.actor,"nextReport"=excluded."nextReport"`;
      const cancelled =
        await tx.$executeRaw`UPDATE "GuestDelivery" SET state='cancelled',updated=now() AT TIME ZONE 'UTC'
       WHERE "hotelId"=${id} AND state='pending'`;
      if (settings.delivery !== "inherit" || !settings.enabled)
        await tx.$executeRaw`UPDATE "FleetNotice" SET state='closed' WHERE state='pending' AND "incidentId" IN
         (SELECT id FROM "FleetIncident" WHERE "hotelId"=${id} AND service LIKE 'guest-%')`;
      const changed = Object.keys(settings).filter(
        (k) =>
          JSON.stringify(settings[k as keyof typeof settings]) !==
          JSON.stringify(previous.settings[k as keyof typeof settings]),
      );
      await tx.auditEvent.create({
        data: {
          username: actor,
          method: "POST",
          route: "/fleet/guest-settings",
          status: 200,
          target: [id, "v" + (version + 1), changed.join(", "), cancelled + " pending cancelled"].join(" · "),
        },
      });
      return { version: version + 1, nextReport: next };
    });
    if (result === null) return reply.notFound("Hotel unavailable or revoked.");
    if (!result) return reply.conflict("Another administrator changed these settings. Reload before saving.");
    return result;
  });
}
