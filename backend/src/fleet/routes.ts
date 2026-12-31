import { reportLifetime as lifetime, reportingService } from "./guest-policy.js";
import { registerGuestSettings } from "./guest-settings.js";
import { registerAuditExport } from "./audit-export.js";
import { contain, registerRelease } from "./containment.js";
import { registerSecurity } from "./security.js";
import { registerGateways } from "./assistant.js";
import { issue } from "./licensing.js";
import { registerSupport } from "./support.js";
import { readCasting, searchCasting } from "./casting.js";
import { readUptime, searchUptime } from "./uptime.js";
import { registerFleetTrends, saveUsage } from "./trends.js";
import { detailJourneys, journeySearch, listJourneys } from "./journeys.js";
import { readQuality, searchQuality } from "./quality.js";
import { mediaInsights,mediaQuery } from "./media-insights.js";
import { history,historySearch,saveHours } from "./history.js";
import { record,registerAutomation,guestDrops } from "./automation.js";
import { assess, clearHealth } from "./health.js";
import { serviceId } from "../alerts/signals.js";
import { registerAlertRules } from "./alert-rules.js";
import type { InventoryCache } from "./inventory-cache.js";
import { recordImages } from "./image-security.js";
import { registerAdminCentre } from "./admin-centre.js";
import { registerDevices } from "./devices.js";
import { registerDirectory } from "./directory.js";
import { fingerprint, registerStandards, standardFor } from "./standards.js";
import { chosenRelease, registerReleases } from "./releases.js";
import { protectTransfers, setActor } from "./transfer.js";
import { findPlace, locked, placement, registerUnits, unitId } from "./units.js";
import type { DeviceTrust } from "./transport.js";
import { branch, visibility } from "./access.js";
import { registerImprovements } from "./improvements.js";
import { registerBrief } from "../operations-brief.js";
import { registerEnrollment } from "./enrollment.js";
import { registerRemote } from "./remote.js";
import { registerCauses } from "./causes.js";
import { registerBatches } from "./batches.js";
import { registerTasks, expire } from "./tasks.js";
import { createHash, randomBytes } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireSignedIn } from "../auth.js";
import { SITE_RIGHTS } from "../permissions.js";
import { hotelId, inventory, report } from "./report.js";

// Omitted means fleet-wide. An explicit empty brand selects unassigned hotels.
const brandName = z.string().max(80).refine(v => !v.includes("\0"))
  .transform(v => v.normalize("NFC").trim().replace(/\s+/g, " ") || null);
const groupName=z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f]+$/);
const regionName=z.string().trim().min(1).max(64).regex(/^[^\x00-\x1f]+$/);
const registration = z
  .object({
    id: hotelId,
    name: z.string().trim().min(1).max(100),
    brand: brandName.optional(),
    region: regionName.optional(),
    siteGroup: groupName.optional(),
    unitId: unitId.optional(),
  })
  .strict()
  // A place in the organisation, or the older text form of one.
  .refine((v) => (v.unitId ? !v.region && !v.siteGroup && !v.brand : !!v.region));
const search = z
  .object({
    brand: brandName.optional(),
    ...branch,
    service: serviceId.optional(),
    q: z.string().trim().max(100).default(""),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    filter: z
      .enum([
        "all", "forecast", "lowScore", "unscored",
        "rooms",
        "offline",
        "attention",
        "healthy",
        "waiting",
        "revoked",
        "tablets",
        "devices",
        "requests",
        "incident",
        "unknownRecovery",
        "untested",
        "verified",
      ])
      .default("all"),
  })
  .strict();
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const site = (req: FastifyRequest) => (req.params as { id: string }).id;
const columns = {
  id: true,
  name: true,
  region: true,
  siteGroup: true,
  brand: true,
  captured: true,
  received: true,
  rooms: true,
  inactive: true,
  tablets: true,
  overdue: true,
  devices: true,
  faults: true,
  unknown: true,
  requests: true,
  managerDown: true,
  issues: true,
  recoveryStatus: true,
  healthScore: true, forecastKeys: true, healthSimulated: true,
} as const;
type Row = Prisma.FleetHotelGetPayload<{ select: typeof columns }> & { revoked: boolean };
export function health(row: Pick<Row, "revoked" | "received" | "issues">, now: number) {
  if (row.revoked) return "revoked";
  if (!row.received) return "waiting";
  if (row.received.getTime() < now - lifetime) return "offline";
  return row.issues ? "attention" : "healthy";
}

function guard(write: boolean) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    await requireSignedIn(req, reply);
    if (reply.sent) return;
    const role = req.account?.role;
    if (role !== "ADMINISTRATOR" && (write || (role !== "VIEWER" && role !== "IT_TECHNICIAN"))) return reply.forbidden("Fleet access required.");
  };
}

export function registerFleet(app: FastifyInstance, db: PrismaClient, trust?: DeviceTrust, cache?: InventoryCache) {
  app.decorate("fleetDb", db);
  const read = { preHandler: guard(false) },
    manage = { preHandler: guard(true) };
  app.addHook("onRequest", async (_, reply) => {
    reply.header("cache-control", "no-store");
  });
  registerEnrollment(app,db,manage,trust);
  registerBrief(app,db,true,guard(false));
  registerImprovements(app,db,guard(false),guard(true));
  registerDirectory(app,db,guard(false));
  registerDevices(app, db, guard(false), guard(true), cache);
  registerAdminCentre(app, db, guard(true), cache);
  registerUnits(app, db, guard(true));
  registerRelease(app, db, guard(true));
  registerAuditExport(app, db, guard(true));
  app.get("/api/fleet/access-options", manage, async () =>
    db.$queryRaw<{ brand: string | null; region: string; count: number }[]>`
      SELECT brand, region, count(*)::int AS count FROM "FleetHotel"
      GROUP BY brand, region ORDER BY brand, region`,
  );
  app.post("/api/fleet/hotels", manage, async (req, reply) => {
    const info = registration.safeParse(req.body);
    if (!info.success) return reply.badRequest("Enter a hotel name, region and a lowercase hotel ID.");
    const key = randomBytes(32).toString("hex");
    const { id, name, unitId: unit, region, siteGroup, brand } = info.data;
    const result = await locked(db, async (tx, units)=>{
      if (unit && !units.has(unit)) return null;
      if (await tx.fleetHotel.count({ where: { id } })) return { count: 0 };
      const place = unit ? placement(units, unit) : await findPlace(tx, units, { region: region!, siteGroup, brand });
      const added=await tx.fleetHotel.createMany({
        data: [{ id, name, ...place, keyHash: hash(key) }],skipDuplicates: true,
      });
      if(added.count && process.env.FLEET_REQUIRE_LICENSE==="1")
        await tx.siteLicense.create({data:{hotelId:info.data.id,revision:0,term:"pending",
          expires:new Date(0),actor:req.account!.username}});
      return added;
    });
    if (!result) return reply.badRequest("Choose where the hotel belongs.");
    if (!result.count) return reply.conflict("Hotel ID already registered.");
    return reply.code(201).send({ id: info.data.id, key });
  });
  app.post("/api/fleet/hotels/:id/brand", manage, async (req, reply) => {
    const id = site(req);
    const info = z.object({ brand: brandName, region: regionName.optional(), siteGroup: groupName.optional() }).strict().safeParse(req.body);
    if (!info.success || !hotelId.safeParse(id).success) return reply.badRequest("Invalid hotel or brand.");
    if (protectTransfers()) return reply.conflict("Use Organisation to review and approve this transfer.");
    const changed = await locked(db, async (tx, units) => {
      await setActor(tx, req.account!.username);
      const old = await tx.fleetHotel.findUnique({ where: { id }, select: { region: true, siteGroup: true } });
      return old ? tx.fleetHotel.updateMany({ where: { id }, data: await findPlace(tx, units, { ...old, ...info.data }) }) : { count: 0 };
    });
    if (!changed.count) return reply.notFound("Hotel not found.");
    req.log.info({ hotelId: id, actor: req.account!.id, ...info.data }, "Site placement updated");
    return { id, brand: info.data.brand };
  });
  // Which rights this hotel lets its site staff hold. Accounts keep their own list; the overlap applies.
  app.post("/api/fleet/hotels/:id/staff-rights", manage, async (req, reply) => {
    const id = site(req);
    const info = z.object({ rights: z.array(z.enum(SITE_RIGHTS)).max(SITE_RIGHTS.length) }).strict().safeParse(req.body);
    if (!info.success || !hotelId.safeParse(id).success) return reply.badRequest("Invalid hotel or rights.");
    const staffRights = SITE_RIGHTS.filter((r) => info.data.rights.includes(r));
    const changed = await db.fleetHotel.updateMany({ where: { id }, data: { staffRights } });
    if (!changed.count) return reply.notFound("Hotel not found.");
    return { id, staffRights };
  });
  // Every hotel, for choosing a site staff account's hotels.
  app.get("/api/fleet/hotel-names", manage, async () =>
    db.fleetHotel.findMany({ select: { id: true, name: true, region: true }, orderBy: { name: "asc" } }),
  );
  for (const action of ["rotate", "revoke"]) {
    app.post("/api/fleet/hotels/:id/" + action, manage, async (req, reply) => {
      const id = site(req);
      const key = action === "rotate" ? randomBytes(32).toString("hex") : null;
      const changed = await db.$transaction(async (tx) => {
        await setActor(tx, req.account!.username);
        const updated = await tx.fleetHotel.updateMany({
          where: { id },
          data: { keyHash: key && hash(key), received: null, ...clearHealth, healthReport: Prisma.DbNull },
        });
        await tx.$executeRaw`UPDATE "GuestDelivery" SET state='cancelled',updated=now() AT TIME ZONE 'UTC' WHERE "hotelId"=${id} AND state='pending'`;
        if(action==="revoke") await tx.supportPeer.updateMany({where:{hotelId:id,revoked:false},
          data:{revoked:true,site:null}});
        const interrupted=await tx.fleetIncident.updateMany({
          where:{hotelId:id,service:reportingService,closed:null},
          data:{closed:new Date(),slot:null,status:"Enrollment changed"},
        });
        if(interrupted.count) await record(tx,"Enrollment changed",id+" · "+reportingService,200,req.account!.username);
        await expire(tx, id, true);
        return updated;
      });
      if (!changed.count) return reply.notFound("Hotel not found.");
      return { id, key };
    });
  }

  // Check the sender before parsing a potentially large hotel inventory.
  async function sender(req: FastifyRequest, reply: FastifyReply) {
    // Also covers requests reaching the normal HTTP listener. Never trust
    // client certificate headers supplied by a browser or reverse proxy.
    if (trust && !trust.accepts(req.raw, site(req))) return reply.unauthorized();
    const key = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? "")?.[1];
    if (!key || !hotelId.safeParse(site(req)).success) return reply.unauthorized();
    const found = await db.fleetHotel.findFirst({
      where: { id: site(req), keyHash: hash(key) },
      select: { id: true },
    });
    if (!found) return reply.unauthorized();
  }
  app.get("/api/fleet/media-insights",read,async(req,reply)=>{
    const query=mediaQuery.safeParse(req.query);
    if(!query.success)return reply.badRequest("Invalid media filters.");
    return mediaInsights(db,req.account!,query.data);
  });
  app.get("/api/fleet/guest-history",read,async(req,reply)=>{
    const query=historySearch.safeParse(req.query);
    if(!query.success)return reply.badRequest("Invalid guest history filters.");
    return history(db,req.account!,query.data);
  });
  app.get("/api/fleet/journeys",read,async(req,reply)=>{
    const filters=journeySearch.safeParse(req.query);
    if(!filters.success) return reply.badRequest("Invalid guest experience filters.");
    return listJourneys(db,req.account!,filters.data);
  });
  app.get("/api/fleet/journeys/:id",read,async(req,reply)=>{
    if(!hotelId.safeParse(site(req)).success) return reply.notFound("Hotel not found.");
    return await detailJourneys(db,req.account!,site(req)) ?? reply.notFound("Hotel not found.");
  });
  app.get("/api/fleet/quality",read,async(req,reply)=>{
    const filters=searchQuality.safeParse(req.query);
    if(!filters.success) return reply.badRequest("Invalid service quality filters.");
    return readQuality(db,req.account!,filters.data);
  });
  app.get("/api/fleet/casting",read,async(req,reply)=>{
    const filters=searchCasting.safeParse(req.query);
    if(!filters.success) return reply.badRequest("Invalid casting filters.");
    return readCasting(db,req.account!,filters.data);
  });
  app.get("/api/fleet/uptime", read, async (req, reply) => {
    const filters = searchUptime.safeParse(req.query);
    return filters.success ? readUptime(db, req.account!, filters.data) : reply.badRequest("Invalid availability filters.");
  });
  registerCauses(app, db, read);
  registerSupport(app,db,guard(true),guard(false));
  registerSecurity(app, db, guard(false));
  registerGateways(app, db, guard(false));
  registerFleetTrends(app, db, guard(false));
  registerAutomation(app,db,guard(true));
  registerGuestSettings(app,db,guard(true));
  registerTasks(app, db, guard(true), sender);
  registerStandards(app, db, guard(true), sender);
  registerReleases(app, db, guard(true), sender);
  registerAlertRules(app, db, guard(true));
  registerBatches(app, db, guard(true));
  registerRemote(app, db, { preHandler: guard(false) }, sender);
  app.post("/api/fleet/report/:id", { onRequest: sender, bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    const parsed = report.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Invalid inventory.");
    const applied = z.string().regex(/^(?:none|[a-z0-9]{3,64})(?:!security)?$/).safeParse(req.headers["x-standards"]);
    const captured = new Date(parsed.data.captured);
    const received = new Date();
    const age = received.getTime() - captured.getTime();
    if (age < -30000 || age > 120000) return reply.badRequest("Check appliance clock.");
    const id = site(req),
      keyHash = hash(req.headers.authorization!.slice(7));
    // Serialize only reports for this property, including key changes. Never
    // read the full room inventory unless the device manager has gone quiet.
    const updated = await db.$transaction(async tx => {
      const [last] = await tx.$queryRaw<{ supportHeldAt: Date | null; supportEvidenceAt: Date | null; healthSimulated: boolean; healthWindow: unknown; prior: unknown; previous: typeof parsed.data.devices }[]>`
        SELECT "supportHeldAt", "supportEvidenceAt", "healthSimulated", "healthWindow", "healthReport"->'journeys' AS prior, CASE WHEN ${parsed.data.devices === null}
          THEN inventory->'devices' END AS previous
        FROM "FleetHotel" WHERE id=${id} AND "keyHash"=${keyHash}
          AND (captured IS NULL OR captured < ${captured}) FOR UPDATE`;
      if (!last) return { count: 0 };
      const counts = inventory(parsed.data, last.previous);
      const scores = assess(parsed.data.signals, counts, last.healthWindow, received.getTime());
      const sample=parsed.data.quality;
      // A restarted reporter first negotiates extensions with a minimal inventory.
      // Keep simulated sites out of live scores and containment until a fresh sample.
      const simulated = !!(parsed.data.signals?.simulated || sample?.simulated || parsed.data.journeys?.simulated ||
        (scores.healthScore == null && last.healthSimulated));
      scores.healthSimulated = simulated;
      const recent=sample && sample.at<=+received+10000 && +received-sample.at<=90000;
      const sec = parsed.data.security;
      const current = sec && +received-sec.at <= 90000 && sec.at <= +received+10000;
      const scored = parsed.data.casting ? { ...scores.healthReport, casting: { ...parsed.data.casting,
        ...(simulated ? { simulated: true } : {}) } } : scores.healthReport;
      const known = parsed.data.uptime ? { ...scored, uptime: { ...parsed.data.uptime, ...(simulated ? { simulated: true } : {}) } } : scored;
      const gate = parsed.data.gateway;
      const wrong = parsed.data.causes;
      const withGateway = gate && +received-gate.at <= 90000 && gate.at <= +received+10000 ? { ...known, gateway: gate } : known;
      const withCauses = wrong && wrong.at <= +received + 10000 ? { ...withGateway, causes: wrong } : withGateway;
      const reportBase = current ? { ...withCauses, security: sec } : withCauses;
      const baseHealth=recent ? {...reportBase,quality:{...sample,
        ...(simulated?{simulated:true}:{})}}:reportBase;
      // Replace the whole window. Polling twice cannot increment totals.
      // Keep room details out of the fleet-wide comparison query.
      const j=parsed.data.journeys;
      const fresh=j && j.at<=+received+10000 && +received-j.at<=90000;
      const reading=fresh?{at:j.at,paths:j.paths,retryEnabled:j.retryEnabled,...(j.profile && {profile:j.profile}),
        ...(simulated?{simulated:true as const}:{})}:undefined;
      const response = current && !simulated
        ? await contain(tx, id, sec, received, last) : {};
      const healthReport = { ...baseHealth, ...(reading && { journeys: reading }),
        ...(last.supportHeldAt && response.supportEvidenceAt && sec?.suspicious === 0 && sec.changed === 0 && sec.firewall === "drop" && { supportVerified: true }) };
      if(reading){
        if(parsed.data.history) await saveHours(tx,id,simulated,parsed.data.history);
        await guestDrops(tx,id,last.prior,reading,received);
      }
      const inventoryData=fresh?{...counts.inventory,journeyEvents:j.events}:counts.inventory;
      const license = await tx.siteLicense.findUnique({ where: { hotelId: id } });
      if (license?.revision) {
        // A recovered appliance may have an older store. Receipt represents
        // the latest accepted inventory, never a historical high-water mark.
        const acknowledged = req.headers["x-license-revision"] === String(license.revision)
          ? license.revision : 0;
        if (license.acknowledged !== acknowledged)
          await tx.siteLicense.update({ where: { hotelId: id }, data: { acknowledged } });
      }
      const result = await tx.fleetHotel.updateMany({
        where: { id, keyHash },
        data: { ...counts, ...response, inventory:inventoryData, standard: applied.data ?? null, ...scores, healthReport, captured, received, directory: parsed.data.directory ?? Prisma.DbNull,
          issues: counts.issues || scores.flagged.length > 0 || (scores.healthScore ?? 100) < 80 },
      });
      const newest = parsed.data.usage;
      if (newest && newest.at <= +received + 10000 && +received - newest.at <= 600000)
        await saveUsage(tx, id, newest, { score: scores.healthScore ?? null, delay: "gateway" in withGateway ? gate!.latencyMs : null }, simulated);
      const place = await tx.fleetHotel.findUniqueOrThrow({ where: { id }, select: { units: true, accessRevision:true } });
      const patches=await recordImages(tx,id,place.accessRevision,simulated,parsed.data.images,captured,received);
      return { count: result.count, license, patches, standards: fingerprint(await standardFor(tx, place?.units ?? [])), updates: await chosenRelease(tx, { id, units: place?.units ?? [] }) };
    });
    if (!updated.count) return reply.conflict("Report expired or superseded.");
    if ("license" in updated && updated.license?.revision)
      reply.header("x-fleet-license", issue(updated.license, req.headers["x-fleet-signature"] === "pq1"));
    reply.header("x-fleet-images","1");
    if ("patches" in updated && updated.patches) reply.header("x-fleet-patches",updated.patches);
    reply.header("x-fleet-routing","1");
    reply.header("x-fleet-timeouts","1").header("x-fleet-checks","1").header("x-fleet-engine","1").header("x-fleet-rule-count","1").header("x-fleet-relay","1");
    if ("standards" in updated) reply.header("x-standards", updated.standards).header("x-updates", updated.updates);
    return reply.header("x-fleet-place","1").header("x-fleet-displays","1").header("x-fleet-profiles","1").header("x-fleet-history","1").header("x-fleet-journeys","1").header("x-fleet-security","1").header("x-fleet-gateway","1").header("x-fleet-protection","1").header("x-fleet-directory","1").header("x-fleet-quality","1").header("x-fleet-usage","1").header("x-fleet-uptime","1").header("x-fleet-causes","1").header("x-fleet-casting","1").header("x-fleet-recovery", "1").header("x-fleet-alerts", "1").header("x-fleet-details", "1").header("x-fleet-health", "1").header("x-fleet-repair", "1").code(204).send();
  });

  app.get("/api/fleet/hotels", read, async (req, reply) => {
    const query = search.safeParse(req.query);
    if (!query.success) return reply.badRequest("Invalid search.");
    const { q, page, filter, brand, service } = query.data;
    const access = visibility(req.account!,query.data);
    const scope = access.sql(brand);
    const now = Date.now(),
      cutoff = new Date(now - lifetime);
    const active = { keyHash: { not: null }, received: { gte: cutoff } };
    const filters: Record<typeof filter, Prisma.FleetHotelWhereInput> = {
      all: {},
      forecast: { ...active, forecastKeys: { isEmpty: false } },
      lowScore: { ...active, healthScore: { lt: 80 } },
      unscored: { ...active, healthScore: null },
      rooms: { rooms: { gt: 0 } },
      healthy: { ...active, issues: false },
      attention: { ...active, issues: true },
      offline: { keyHash: { not: null }, received: { lt: cutoff } },
      waiting: { keyHash: { not: null }, received: null },
      revoked: { keyHash: null },
      tablets: { ...active, overdue: { gt: 0 } },
      devices: { ...active, OR: [{ faults: { gt: 0 } }, { managerDown: true }] },
      requests: { ...active, requests: { gt: 0 } },
      incident: { ...active, recoveryStatus: "incident" },
      unknownRecovery: { ...active, OR: [{ recoveryStatus: "unknown" }, { recoveryStatus: null }] },
      untested: { ...active, recoveryStatus: "untested" },
      verified: { ...active, recoveryStatus: "verified" },
    };
    const contains = { contains: q.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const };
    const where = {
      ...(brand !== undefined ? { brand } : {}),
      AND: [access.where, filters[filter], service ? { ...active, flagged: { has: service } } : {}, q ? { OR: [{ id: contains }, { name: contains }, { region: contains }, { siteGroup: contains }, { brand: contains }] } : {}],
    };
    const size = 25;
    const hotels = db.fleetHotel;
    // Compute all global counters from one snapshot and one pass over the scalar
    // columns. Never load inventory JSON to count or paginate the fleet.
    const [[summary], total, rows, brands, grouped] = await db.$transaction(
      [
        db.$queryRaw<Record<string, number>[]>`
        SELECT count(*)::int AS hotels,
          count(*) FILTER (WHERE online AND "healthSimulated")::int AS simulated,
          round(avg("healthScore") FILTER (WHERE online))::int AS "averageScore",
          count("healthScore") FILTER (WHERE online)::int AS scored,
          count(*) FILTER (WHERE online AND "healthScore" < 80)::int AS "lowScore",
          count(*) FILTER (WHERE online AND cardinality("forecastKeys") > 0)::int AS forecast,
          count(*) FILTER (WHERE online)::int AS online,
          count(*) FILTER (WHERE online AND issues)::int AS attention,
          count(*) FILTER (WHERE registered AND received IS NOT NULL AND NOT online)::int AS offline,
          count(*) FILTER (WHERE registered AND received IS NULL)::int AS waiting,
          count(*) FILTER (WHERE NOT registered)::int AS revoked,
          count(*) FILTER (WHERE online AND "recoveryStatus"='verified')::int AS verified,
          count(*) FILTER (WHERE online AND "recoveryStatus"='incident')::int AS incident,
          count(*) FILTER (WHERE online AND "recoveryStatus"='untested')::int AS untested,
          count(*) FILTER (WHERE online AND coalesce("recoveryStatus",'unknown')='unknown')::int AS "unknownRecovery",
          coalesce(sum(rooms),0)::float8 AS rooms,coalesce(sum(tablets),0)::float8 AS tablets,
          coalesce(sum(devices),0)::float8 AS devices,
          coalesce(sum(overdue) FILTER (WHERE online),0)::float8 AS overdue,
          coalesce(sum(faults) FILTER (WHERE online),0)::float8 AS faults,
          coalesce(sum(unknown) FILTER (WHERE online),0)::float8 AS unknown,
          coalesce(sum(requests) FILTER (WHERE online),0)::float8 AS requests
        FROM (SELECT "healthSimulated","healthScore","forecastKeys","recoveryStatus",rooms,tablets,devices,overdue,faults,unknown,requests,issues,received,
          "keyHash" IS NOT NULL AS registered, "keyHash" IS NOT NULL AND received>=${cutoff} AS online
          FROM "FleetHotel" ${scope}) h`,
        hotels.count({ where }),
        hotels.findMany({
          where,
          select: { ...columns, keyHash: true },
          orderBy: filter === "forecast" || filter === "lowScore" || service
            ? [{ healthScore:"asc" }, { name:"asc" }, { id:"asc" }]
            : [{ name: "asc" }, { id: "asc" }],
          skip: (page - 1) * size,
          take: size,
        }),
        db.$queryRaw<{ brand: string | null; count: number }[]>`
          SELECT brand, count(*)::int AS count FROM "FleetHotel" ${access.sql()} GROUP BY brand ORDER BY brand`,
        // Aggregate compact service:state codes and flagged service IDs together.
        // Split only the distinct values, never every observation across the fleet.
        db.$queryRaw<{ item:string; n:number }[]>`
          SELECT unnest("serviceChecks" || flagged) AS item, count(*)::int AS n
          FROM (SELECT "serviceChecks",flagged,received,"keyHash" IS NOT NULL AS registered FROM "FleetHotel" ${scope}) h
          WHERE registered AND received >= ${cutoff}
          GROUP BY item`,
      ],
      { isolationLevel: "RepeatableRead" },
    );
    const totals = new Map(grouped.map(r=>[r.item,r.n]));
    const coverage = serviceId.options.map(service => ({
      service, count: totals.get(service) ?? 0,
      up: totals.get(service+":up") ?? 0, failed: totals.get(service+":down") ?? 0,
      degraded: totals.get(service+":warning") ?? 0, unknown: totals.get(service+":unknown") ?? 0,
    })).filter(r=>r.up+r.failed+r.degraded+r.unknown>0)
      .sort((a,b)=>b.count-a.count || a.service.localeCompare(b.service));
    return {
      now,
      page,
      size,
      total,
      summary: { ...summary, coverage, impacts: coverage.filter(s=>s.count>0).map(({service,count})=>({service,count})) },
      restricted: access.restricted,
      brands,
      rows: rows.map(({ keyHash, ...row }) => {
        const status = health({ ...row, revoked: keyHash === null }, now);
        const current = status === "healthy" || status === "attention";
        return { ...row, status, healthScore: current ? row.healthScore : null,
          forecastKeys: current ? row.forecastKeys : [] };
      }),
    };
  });

  app.get("/api/fleet/hotels/:id", read, async (req, reply) => {
    const hotel = await db.fleetHotel.findFirst({
      where: { AND: [{ id: site(req) },visibility(req.account!).where] },
      select: { ...columns, keyHash: true, inventory: true, healthReport: true, staffRights: true },
    });
    if (!hotel) return reply.notFound("Hotel not found.");
    const { keyHash, ...row } = hotel;
    // Only the scoped security endpoint serves these observations.
    if (row.healthReport && typeof row.healthReport === "object" && !Array.isArray(row.healthReport))
      {
        delete row.healthReport.security;
        delete row.healthReport.supportVerified;
        delete row.healthReport.gateway;
        delete row.healthReport.journeys;
        delete row.healthReport.casting;
      }
    if(row.inventory && typeof row.inventory==="object" && !Array.isArray(row.inventory))
      delete row.inventory.journeyEvents;
    if (
      req.account?.role !== "ADMINISTRATOR" &&
      row.inventory &&
      typeof row.inventory === "object" &&
      !Array.isArray(row.inventory)
    )
      delete row.inventory.configuration;
    const status = health({ ...row, revoked: keyHash === null }, Date.now());
    return status === "healthy" || status === "attention" ? { ...row, status } :
      { ...row, status, healthReport: null, healthScore: null, forecastKeys: [] };
  });
}
