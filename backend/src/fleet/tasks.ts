import { expire, expireMany } from "./task-expiry.js";
export { expire, expireMany } from "./task-expiry.js";
import {managedEquipment} from "./equipment.js";
import { managedDefaults, validAlignment } from "./admin-centre.js";
import { registerRoutingBatches } from "./routing-batches.js";
import { refusal } from "./routing.js";
import { issue, licensedChange } from "./licensing.js";
import { record, validRepair } from "./automation.js";
import { artIds, assetId, type Wireless } from "./wireless.js";
import { createHash } from "node:crypto";
import type { PrismaClient, Prisma } from "@prisma/client";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { historyFields, operation, result } from "./commands.js";
import type { inventory } from "./report.js";
import { keepResult, mayRun, takeImage, type SiteAction } from "./site-actions.js";
import { effectiveRights } from "./site.js";

type Check = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
const site = (req: FastifyRequest) => (req.params as { id: string }).id;
const request = z.object({ id: z.guid(), payload: operation }).strict();
const senderHash = (req: FastifyRequest) =>
  createHash("sha256").update(req.headers.authorization!.slice(7)).digest("hex");
const now = () => new Date();
const pollHints = z.object({ knownArt: z.array(assetId).max(2) });

// A content hash identifies immutable bytes. Share in-flight reads across hotel
// polls on this server. Four entries bound the cache even with 4 MiB uploads.
export function artworkReader(db: PrismaClient) {
  type Encoded = { mime: string; dataBase64: string };
  const cache = new Map<string, Promise<Encoded>>();
  return (id: string) => {
    const hit = cache.get(id);
    if (hit) return hit;
    if (cache.size >= 4) cache.delete(cache.keys().next().value!);
    const pending = db.portalAsset
      .findUniqueOrThrow({ where: { id } })
      .then((a) => ({ mime: a.mime, dataBase64: a.data.toString("base64") }))
      .catch((error) => {
        if (cache.get(id) === pending) cache.delete(id);
        throw error;
      });
    cache.set(id, pending);
    return pending;
  };
}

export function registerTasks(app: FastifyInstance, db: PrismaClient, admin: Check, sender: Check) {
  registerRoutingBatches(app,db,admin,expireMany);
  const artwork = artworkReader(db);
  const endpoint = "/api/fleet/hotels/:id/actions";
  app.get(endpoint, { preHandler: admin }, async (req) => {
    const hotelId = site(req);
    const open = await db.fleetTask.findUnique({ where: { slot: hotelId }, select: { expires: true } });
    if (open && open.expires <= now()) await expire(db, hotelId);
    return db.fleetTask.findMany({
      where: { hotelId },
      select: historyFields,
      orderBy: { created: "desc" },
      take: 50,
    });
  });

  app.post(endpoint, { preHandler: admin }, async (req, reply) => {
    const parsed = request.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(parsed.error.issues[0].message);
    const { id, payload } = parsed.data;
    const hotelId = site(req),
      actor = req.account!;
    const response = await db.$transaction(async (tx) => {
      // Serialize enrollment changes, validation and queue admission for this hotel.
      await tx.$queryRaw`SELECT id FROM "FleetHotel" WHERE id=${hotelId} FOR UPDATE`;
      const hotel = await tx.fleetHotel.findUnique({ where: { id: hotelId } });
      if (hotel?.supportHeldAt) return "Remote support suspended by security policy.";
      if (!hotel?.keyHash || !hotel.received || Date.now() - hotel.received.getTime() > 180000)
        return "Hotel is not reporting.";
      if (licensedChange(payload.kind) && await tx.siteLicense.count({where:{hotelId,expires:{lte:now()}}}))
        return "License expired. Renew in Site access.";
      const inv = hotel.inventory as ReturnType<typeof inventory>["inventory"];
      if (!inv?.configuration) return "Remote management is disabled at this hotel.";
      let target = "Room iPads";
      if (payload.kind === "routing") {
        if(payload.rollout) return "Use the batch endpoint.";
        const denied=refusal(inv.configuration.routing,payload);
        if (denied) return denied;
        target="Gateway "+payload.change.action+" "+payload.base.slice(0,12);
      } else if ("device" in payload) {
        const d = inv.devices.find((d) => d.id === payload.device && d.room === payload.room);
        if (!d || hotel.managerDown) return "Device is no longer assigned or the device manager is offline.";
        if (payload.kind === "restart" && !["android-tv", "chromecast"].includes(d.platform))
          return "Restart unavailable for this platform.";
        if (payload.kind==="restart"&&await managedEquipment(tx,hotel.units,d.kind))
          return "Managed devices require independent review in Admin centre → Equipment.";
        target = (d.room ? "Room " + d.room : "Unassigned") + " · " + d.id;
      } else if (payload.kind === "policy") {
        if (await managedDefaults(tx, hotel.units))
          return "These iPad defaults are centrally managed. Request a correction in Admin centre → Compliance.";
        if (payload.settings.version !== inv.configuration.policy.version)
          return "Reload the hotel settings.";
      } else {
        const lineup = inv.configuration.channels;
        const before = "id" in payload ? lineup.find((c) => c.id === payload.id) : undefined;
        if ("id" in payload && before?.version !== payload.version)
          return "The channel has changed. Reload it.";
        if (
          "channel" in payload &&
          lineup.some((c) => c.number === payload.channel.number && c.id !== before?.id)
        )
          return "Channel number already used.";
        const row = "channel" in payload ? payload.channel : before!;
        target = row.kind + " " + row.number + " · " + row.name;
      }
      await expire(tx, hotelId);
      const queued = await tx.fleetTask.createMany({
        data: [
          {
            id,
            hotelId,
            actorId: actor.id,
            actor: actor.username,
            kind: payload.kind,
            target,
            payload,
            slot: hotelId,
            state: "queued",
            expires: new Date(Date.now() + 90000),
          },
        ],
        skipDuplicates: true,
      });
      return queued.count ? null : "Action already submitted or another operation is in progress.";
    });
    if (response) return reply.conflict(response);
    return reply.code(202).send({ id });
  });

  app.post("/api/fleet/report/:id/next", { onRequest: sender }, async (req, reply) => {
    const hotelId = site(req);
    const candidate = await db.fleetTask.findUnique({ where: { slot: hotelId } });
    if (!candidate || candidate.state !== "queued") return reply.code(204).send();
    const job = await db.$transaction(async (tx) => {
      // Do not race a policy activation or a move between units at pickup.
      if (candidate.kind === "alignment" || candidate.kind === "policy" || candidate.kind === "restart")
        await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(813382561)`;
      const valid = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "FleetHotel" WHERE id=${hotelId} AND "supportHeldAt" IS NULL AND "keyHash"=${senderHash(req)} FOR UPDATE`;
      if (!valid.length) return null;
      if (candidate.kind==="alignment" || licensedChange(candidate.kind)) {
        const license = await tx.siteLicense.findUnique({ where: { hotelId } });
        if (license && license.expires <= now()) {
          await tx.fleetTask.updateMany({
            where: { id: candidate.id, state: "queued" },
            data: { state: "cancelled", slot: null, finished: now(), outcome: "Site license expired before pickup." },
          });
          return null;
        }
        // Renewal can precede the next inventory report. Keep the job queued
        // until a pinned site reports the new revision on its next poll.
        const revision = req.headers["x-license-revision"];
        if (license && revision !== undefined && String(license.revision) !== revision) {
          reply.header("x-fleet-license", issue(license, req.headers["x-fleet-signature"] === "pq1"));
          return null;
        }
      }
      const user = await tx.user.findUnique({
        where: { id: candidate.actorId },
        select: { role: true, active: true, fleetHotels: true, siteRights: true },
      });
      let blockedRestart=false;
      if(candidate.kind==="restart"){
        const h=await tx.fleetHotel.findUniqueOrThrow({where:{id:hotelId},select:{units:true,inventory:true}});
        const d=(h.inventory as ReturnType<typeof inventory>["inventory"])?.devices?.find(x=>x.id===(candidate.payload as {device:string}).device);
        blockedRestart=!d||await managedEquipment(tx,h.units,d.kind);
      }
      const blockedByPolicy = candidate.kind === "policy" && await managedDefaults(tx,
        (await tx.fleetHotel.findUniqueOrThrow({ where: { id: hotelId }, select: { units: true } })).units);
      if (blockedRestart || blockedByPolicy || (candidate.kind==="alignment" && !await validAlignment(tx,candidate))) {
        const cancelled = await tx.fleetTask.updateMany({where:{id:candidate.id,state:"queued"},
          data:{state:"cancelled",slot:null,finished:now(),outcome:"The reviewed policy, hotel or administrator changed."}});
        if(cancelled.count) await record(tx,"Alignment blocked",hotelId+" · "+candidate.id,409);
        return null;
      }
      if (candidate.kind==="repair" && !(await validRepair(tx,candidate))) {
        const cancelled=await tx.fleetTask.updateMany({where:{id:candidate.id,state:"queued"},
          data:{slot:null,state:"cancelled",finished:now(),outcome:"Policy, authority or local evidence changed."}});
        if (cancelled.count) await record(tx,"Pickup blocked",hotelId+" · "+candidate.id,409);
        return null;
      }
      // Re-check access at delivery: a site staff action needs the right at this hotel still.
      const request = candidate.kind === "site" ? (candidate.payload as { request: SiteAction }).request : null;
      const hotel = request && (await tx.fleetHotel.findUnique({ where: { id: hotelId }, select: { staffRights: true } }));
      const allowed = !!user?.active && (request
        ? user.role === "SITE_STAFF" && user.fleetHotels.includes(hotelId) && !!hotel &&
          mayRun(effectiveRights(user, hotel), request.action)
        : user.role === "ADMINISTRATOR");
      if (!allowed) {
        await tx.fleetTask.updateMany({
          where: { id: candidate.id, state: "queued" },
          data: { slot: null, state: "cancelled", finished: now(), outcome: request ? "Access changed." : "Administrator access revoked." },
        });
        return null;
      }
      const claimed = await tx.fleetTask.updateMany({
        where: { id: candidate.id, state: "queued", slot: hotelId, expires: { gt: now() } },
        data: { state: "claimed", claimed: now(), expires: new Date(Date.now() + 120000) },
      });
      if (!claimed.count) {
        await expire(tx, hotelId);
        return null;
      }
      if (candidate.kind==="alignment") await record(tx,"Alignment claimed",hotelId+" · "+candidate.id);
      if (candidate.kind==="repair") await record(tx,"Repair claimed",hotelId+" · "+candidate.id);
      const { id, actor, payload, expires } = candidate;
      return { id, hotelId, actor, payload, expires };
    });
    if (!job) return reply.code(204).send();
    const held = (job.payload as { request?: SiteAction }).request;
    if (held && "dataBase64" in held) {
      const data = takeImage(job.id);
      if (!data) {
        await db.fleetTask.updateMany({
          where: { id: job.id, state: "claimed" },
          data: { state: "failed", outcome: "The image is no longer at the hub. Upload it again.", finished: now(), slot: null },
        });
        return reply.code(204).send();
      }
      return { ...job, payload: { kind: "site", request: { ...held, dataBase64: data } } };
    }
    // Artwork is stored once at the hub, never duplicated in a task or audit log.
    const payload = job.payload as { changes?: { wifi?: Wireless }; restore?: string };
    if (!payload.restore && payload.changes?.wifi) {
      // Only the authenticated hotel's claimed job can select assets.
      // Older reporters send {} and receive the complete set.
      const hints = pollHints.safeParse(req.body);
      const ids = artIds(payload.changes.wifi).filter(
        (id) => !hints.success || !hints.data.knownArt.includes(id),
      );
      if (ids.length) {
        const art = await Promise.all(ids.map(artwork));
        return { ...job, payload: { ...payload, art } };
      }
    }
    return job;
  });

  app.post("/api/fleet/report/:id/result", { onRequest: sender }, async (req, reply) => {
    const parsed = result.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Invalid result.");
    const hotelId = site(req),
      { id, state, outcome, data } = parsed.data;
    const done = await db.$transaction(async tx=>{
      const updated=await tx.fleetTask.updateMany({
        where: { id, hotelId, slot: hotelId, state: "claimed", expires: { gt: now() } },
        data: { state, outcome, finished: now(), slot: null },
      });
      if (updated.count) {
        const kind = (await tx.fleetTask.findUnique({where:{id},select:{kind:true}}))?.kind;
        if (kind === "repair" || kind === "alignment")
          await record(tx,kind === "repair" ? "Repair result" : "Alignment result",hotelId+" · "+id+" · "+state,state==="completed"?202:409);
      }
      return updated;
    });
    if (!done.count) return reply.conflict("Action already closed.");
    if (data !== undefined && state === "completed") {
      const task = await db.fleetTask.findUnique({ where: { id }, select: { kind: true, actorId: true } });
      if (task?.kind === "site") keepResult(id, task.actorId, data);
    }
    return reply.code(204).send();
  });
}
