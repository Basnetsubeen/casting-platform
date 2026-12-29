import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import {roomTvFor} from "./guest-services/token.js";
import {fromGuestWifi} from "./guest-network.js";
import { requirePermission } from "./auth.js";
import { zodMessage } from "./zod-message.js";

export function visibleAnnouncements(now: Date) {
  return { isActive: true, AND: [
    { OR: [{ startDate: null }, { startDate: { lte: now } }] },
    { OR: [{ endDate: null }, { endDate: { gt: now } }] },
  ] };
}

const instant = z.iso.datetime({offset:true}).transform(v => new Date(v)).pipe(z.date());
const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const fields = z.object({
  title: z.string().trim().min(1).max(100),
  message: z.string().trim().min(1).max(500),
  priority: z.enum(["LOW","NORMAL","HIGH","URGENT"]).optional(),
  isActive: z.boolean().optional(),
  backgroundColor: colour.optional(), textColor: colour.optional(),
  startDate: instant.nullable().optional(), endDate: instant.nullable().optional(),
});
const repeat = fields.extend({
  startDate: instant, endDate: instant, frequency: z.enum(["daily","weekly"]),
  count: z.number().int().min(2).max(12),
}).strict();
const updates = fields.partial().extend({version: instant.optional()}).strict()
  .refine(data => Object.keys(data).some(k => k !== "version"), "Choose a field to update");
const invalid = (start?:Date|null,end?:Date|null) => start && end && +start >= +end;
const orderError = "End must be after start";
const stale = "This announcement has changed. Refresh before trying again.";

export function registerAnnouncements(app: FastifyInstance, db: PrismaClient, now = () => new Date()) {
  app.get("/api/announcements", async (_,reply) => {
    reply.header("Cache-Control","no-store");
    return db.announcement.findMany({where:visibleAnnouncements(now()),orderBy:{createdAt:"desc"}});
  });
  app.get("/api/admin/announcements", { preHandler: requirePermission("content.manage") }, async (_,reply) => {
    reply.header("Cache-Control","no-store");
    const announcements = await db.announcement.findMany({orderBy:[{updatedAt:"desc"},{id:"asc"}]});
    const reports = await db.$queryRaw<{id:string;version:Date;count:number;last:Date}[]>`
      SELECT a.id, r.version, COUNT(*)::int AS count, MAX(r."displayedAt") AS last
      FROM "AnnouncementReceipt" r JOIN "Announcement" a
      ON r."announcementId"=a.id AND a."updatedAt"=r.version
      GROUP BY a.id,r.version`;
    const byId=new Map(reports.map(r=>[r.id,r]));
    return {at:now(), announcements:announcements.map(a=>{
      const row=byId.get(a.id);
      return {...a,delivery:row && +row.version===+a.updatedAt ? {screens:row.count,last:row.last} : {screens:0,last:null}};
    })};
  });
  app.post("/api/tv/announcement-receipt", {bodyLimit:1024}, async (req,reply)=>{
    if(fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    const parsed=z.strictObject({id:z.string().min(1).max(100),version:instant}).safeParse(req.body);
    if(!parsed.success) return reply.badRequest("Missing message or version");
    const binding=await roomTvFor(db,req);
    if(!binding) return reply.unauthorized("Enrol the TV first");
    if(binding.tv.resetId || !binding.room.isActive) return reply.forbidden("Screen unavailable");
    const {id,version}=parsed.data, at=now();
    // Check the current revision, visibility and enrolment again at write time.
    // A replay or expired message has no effect and reveals no campaign data.
    await db.$executeRaw`
      INSERT INTO "AnnouncementReceipt" ("announcementId","tvId","version","displayedAt")
      SELECT a.id,t.id,a."updatedAt",${at} FROM "Announcement" a
      CROSS JOIN "RoomTv" t JOIN "Room" r ON r.id=t."roomId"
      WHERE t.id=${binding.tv.id} AND t."tokenHash"=${binding.tv.tokenHash}
        AND t."resetId" IS NULL AND r."isActive"
        AND a.id=${id} AND a."updatedAt"=${version} AND a."isActive"
        AND (a."startDate" IS NULL OR a."startDate"<=${at})
        AND (a."endDate" IS NULL OR a."endDate">${at})
      ON CONFLICT DO NOTHING`;
    return reply.code(204).send();
  });
  app.post("/api/announcements", { preHandler: requirePermission("content.manage") }, async (req,reply) => {
    const parsed = fields.strict().safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    if (invalid(parsed.data.startDate,parsed.data.endDate)) return reply.badRequest(orderError);
    const row = await db.announcement.create({data:parsed.data});
    req.auditTarget = "/api/announcements/" + row.id;
    return row;
  });
  app.post("/api/admin/announcement-series", { preHandler: requirePermission("content.manage") }, async (req,reply) => {
    const parsed = repeat.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const {startDate,endDate,frequency,count,...data} = parsed.data;
    const step = (frequency === "daily" ? 1 : 7) * 86400000;
    if (invalid(startDate,endDate)) return reply.badRequest(orderError);
    if (+endDate - +startDate > step) return reply.badRequest("The next message would overlap this one");
    if (+endDate <= +now()) return reply.badRequest("The first occurrence has already ended");
    // One database transaction. No timers or dependency on the controller staying online.
    const result = await db.announcement.createMany({data:Array.from({length:count}, (_,i) => ({
      ...data, startDate:new Date(+startDate+i*step), endDate:new Date(+endDate+i*step),
    }))});
    req.auditTarget = "/api/admin/announcement-series " + frequency + " x" + count + " from " + startDate.toISOString();
    return result;
  });
  app.put("/api/announcements/:id", { preHandler: requirePermission("content.manage") }, async (req,reply) => {
    const parsed = updates.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const {version,...data} = parsed.data;
    const {id} = req.params as { id:string };
    const row = await db.announcement.findUnique({where:{id}});
    if (!row) return reply.notFound("Announcement not found");
    const next = {...row,...data};
    if (invalid(next.startDate,next.endDate)) return reply.badRequest(orderError);
    const [result,saved] = await db.$transaction([
      db.announcement.updateMany({where:{id,updatedAt:version ?? row.updatedAt},data}),
      db.announcement.findUnique({where:{id}}),
    ]);
    if (!result.count) return reply.conflict(stale);
    if (data.isActive !== undefined) req.auditTarget = "/api/announcements/" + id + (data.isActive ? " enabled" : " paused");
    return saved;
  });
  app.delete("/api/announcements/:id", { preHandler: requirePermission("content.manage") }, async (req,reply) => {
    const query = z.object({version:instant.optional()}).strict().safeParse(req.query);
    if (!query.success) return reply.badRequest(zodMessage(query.error));
    const result = await db.announcement.deleteMany({where:{id:(req.params as {id:string}).id,updatedAt:query.data.version}});
    if (!result.count) return reply.conflict(stale);
    return {message:"Announcement deleted"};
  });
}
