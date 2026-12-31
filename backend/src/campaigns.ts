import { createHash } from "node:crypto";
import type { PrismaClient, Room } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { fromGuestWifi } from "./guest-network.js";
import { occupied } from "./guest-services/occupied.js";
import { languageOf } from "./guest-services/language.js";
import { isOpen } from "./guest-services/orders.js";
import { roomTvFor } from "./guest-services/token.js";
import { TILE_TYPES } from "./tv/schema.js";
import type { PublicAnnouncement } from "./tv/store.js";
import { zodMessage } from "./zod-message.js";

const PRIORITY = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
const AUDIENCES = ["all", "rooms", "group", "language", "vip", "leaving"] as const;
const NEEDS: Record<string, string> = { rooms: "Choose at least one room.", group: "Choose a guest group.", language: "Choose a language." };
const minute = z.number().int().min(0).max(1439).nullish();
const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/).nullish();
const saved = z.object({
  title: z.string().trim().min(1, "Enter a title").max(80), message: z.string().trim().min(1, "Enter a message").max(400),
  priority: z.enum(PRIORITY).default("NORMAL"), isActive: z.boolean().default(true),
  startDate: z.coerce.date().nullish(), endDate: z.coerce.date().nullish(),
  days: z.array(z.number().int().min(0).max(6)).max(7).default([]), fromMinute: minute, toMinute: minute,
  audience: z.enum(AUDIENCES).default("all"), audienceValues: z.array(z.string().min(1).max(80)).max(1000).default([]),
  tile: z.enum(TILE_TYPES).nullish(), imageId: z.string().min(1).max(80).nullish(),
  backgroundColor: colour, textColor: colour,
}).strict().superRefine((v, ctx) => {
  const no = (message: string) => ctx.addIssue({ code: "custom", message });
  if (NEEDS[v.audience] && !v.audienceValues.length) no(NEEDS[v.audience]);
  if (v.startDate && v.endDate && v.endDate <= v.startDate) no("The end must be after the start.");
  if ((v.fromMinute == null) !== (v.toMinute == null)) no("Enter both hours, or neither.");
});

/** The version someone was looking at, so an edit made meanwhile isn't lost. */
const instant = z.iso.datetime({ offset: true }).transform((v) => new Date(v));
const STALE = "This announcement has changed. Refresh before trying again.";

/** A saved announcement. Everything past the old columns is optional, so older rows and test doubles count as "everyone, always". */
export type Campaign = PublicAnnouncement & Partial<{ createdAt: Date; days: number[]; fromMinute: number | null; toMinute: number | null; audience: string; audienceValues: string[]; image: { url: string } | null }>;
type Guest = Pick<Room, "roomNumber" | "stayId" | "isActive" | "guestDisplayName" | "reservationId" | "guestDeparture" | "guestVip" | "guestLanguage">;
type Group = { id: string; stays: string[] };
/** `guest` only for a TV or tablet the hotel set up: the room number in a link proves nothing. */
export type Viewer = { roomNumber?: string; guest: Guest | null; groups: Group[] };

export function due(c: Campaign, now: Date): boolean {
  const from = c.fromMinute ?? null, to = c.toMinute ?? null;
  if (!c.isActive || (c.startDate && c.startDate > now) || (c.endDate && c.endDate <= now) || !isOpen({ opensAt: from, closesAt: to }, now)) return false;
  const afterMidnight = from !== null && to !== null && from > to && now.getHours() * 60 + now.getMinutes() < to;
  return !c.days?.length || c.days.includes((now.getDay() + (afterMidnight ? 6 : 0)) % 7);
}
export const state = (c: Campaign, now: Date) => !c.isActive ? "off" : c.endDate && c.endDate <= now ? "ended" : due(c, now) ? "showing" : "waiting";

export function aimedAt(c: Campaign, { roomNumber, guest, groups }: Viewer, now: Date): boolean {
  const values = c.audienceValues ?? [];
  if ((c.audience ?? "all") === "all") return true;
  if (c.audience === "rooms") return !!roomNumber && values.includes(roomNumber);
  if (!guest || !occupied(guest)) return false;
  switch (c.audience) {
    case "group": return groups.some((g) => values.includes(g.id) && g.stays.includes(guest.stayId));
    case "language": return values.includes(languageOf(guest.guestLanguage) ?? "");
    case "vip": return !!guest.guestVip?.trim();
    // Today or tomorrow, by the hotel's clock.
    case "leaving": return !!guest.guestDeparture && guest.guestDeparture < new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
    default: return false;
  }
}

const rank = (c: Campaign) => PRIORITY.indexOf(c.priority.toUpperCase() as "LOW");
/** What one screen shows now: three at most, the most important first. Who it is aimed at never leaves the server. */
export const show = (list: Campaign[], who: Viewer, now: Date): PublicAnnouncement[] => list.filter((c) => due(c, now) && aimedAt(c, who, now))
  .sort((a, b) => rank(b) - rank(a) || (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0)).slice(0, 3)
  .map(({ id, title, message, priority, isActive, startDate, endDate, backgroundColor, textColor, tile, image, updatedAt }) => ({ ...(updatedAt && { updatedAt }), id, title, message, priority, isActive, startDate, endDate, backgroundColor, textColor, tile: tile ?? null, imageUrl: image?.url ?? null }));

const pad = (h: number) => String(h).padStart(2, "0") + ":00";
/** One thing to change, or null. It waits for enough stays, so a quiet first evening isn't called a failure. */
export function advice(c: { state: string; days: number; aimed: number; reached: number; opened: number; tile: string | null; picture: boolean; fromMinute: number | null; toMinute: number | null; busiest: number | null }): string | null {
  if (c.state !== "showing" && c.state !== "waiting") return null;
  if (!c.reached) return c.state === "showing" && c.days >= 1 && c.aimed >= 5 ? "No room TV has shown it in a day. Check that the TV class shows announcements." : null;
  if (c.busiest !== null && c.fromMinute !== null && c.toMinute !== null && !isOpen({ opensAt: c.fromMinute, closesAt: c.toMinute }, new Date(2000, 0, 1, c.busiest)))
    return `Most guests look at the TV around ${pad(c.busiest)}, which is outside its hours.`;
  if (c.tile && c.reached >= 20 && c.opened / c.reached < 0.03) return c.picture ? "Few guests open it. Try a shorter title or a clearer offer." : "Few guests open it. A picture usually helps.";
  return null;
}

/** One way, so a saved view can't be traced to a room or a guest. */
const stayKey = (id: string, stayId: string) => createHash("sha256").update(id + ":" + stayId).digest("hex");
const done = new Set<string>();
let hourOf = -1;
/** Counts each stay once per hour. A failed count never costs the guest their screen. */
export async function countViews(db: PrismaClient, ids: string[], stayId: string, now: Date) {
  const hour = Math.floor(now.getTime() / 3600_000);
  if (hour !== hourOf) { done.clear(); hourOf = hour; }
  const fresh = ids.filter((id) => !done.has(id + stayId)), bit = 1 << now.getHours();
  await Promise.all(fresh.map(async (id) => {
    done.add(id + stayId);
    await db.$executeRaw`INSERT INTO "AnnouncementView" ("announcementId","stay","hours") VALUES (${id},${stayKey(id, stayId)},${bit})
      ON CONFLICT ("announcementId","stay") DO UPDATE SET "hours" = "AnnouncementView"."hours" | ${bit}`.catch(() => done.delete(id + stayId));
  }));
}
export const countOpened = (db: PrismaClient, id: string, stayId: string) =>
  db.announcementView.updateMany({ where: { announcementId: id, stay: stayKey(id, stayId), openedAt: null }, data: { openedAt: new Date() } });

export function registerCampaigns(app: FastifyInstance, db: PrismaClient) {
  const key = (req: { params: unknown }) => (req.params as { id: string }).id;
  const withImage = { image: { select: { url: true } } };
  const picture = async (id?: string | null) => !id || !!(await db.mediaGallery.findFirst({ where: { id, type: "IMAGE" }, select: { id: true } }));

  // Anyone on the TV network can read this, so only what every room sees.
  app.get("/api/announcements", async () => show(await db.announcement.findMany({ where: { isActive: true, audience: "all" }, include: withImage }), { guest: null, groups: [] }, new Date()));

  app.get("/api/ops/announcements", { preHandler: requirePermission("content.manage") }, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const now = new Date();
    const [list, rooms, groups, classes, totals, hours, receipts] = await Promise.all([
      db.announcement.findMany({ orderBy: { createdAt: "desc" }, include: withImage }),
      db.room.findMany({ where: { isActive: true }, orderBy: { roomNumber: "asc" }, select: { roomNumber: true, stayId: true, isActive: true, guestDisplayName: true, reservationId: true, guestDeparture: true, guestVip: true, guestLanguage: true, _count: { select: { tvs: true } } } }),
      db.guestGroup.findMany({ orderBy: { name: "asc" } }), db.tvClass.findMany({ orderBy: { name: "asc" }, select: { name: true, published: true } }),
      db.$queryRaw<{ id: string; reached: number; opened: number }[]>`SELECT "announcementId" AS id, count(*)::int AS reached, count("openedAt")::int AS opened FROM "AnnouncementView" GROUP BY 1`,
      db.$queryRaw<{ id: string; hour: number; stays: number }[]>`SELECT "announcementId" AS id, h AS hour, count(*)::int AS stays FROM "AnnouncementView", generate_series(0, 23) h WHERE ("hours" >> h) & 1 = 1 GROUP BY 1, 2`,
      db.$queryRaw<{ id: string; screens: number; last: Date }[]>`SELECT a.id, count(*)::int AS screens, max(r."displayedAt") AS last FROM "AnnouncementReceipt" r JOIN "Announcement" a ON a.id = r."announcementId" AND a."updatedAt" = r.version GROUP BY a.id`,
    ]);
    // Only campaigns that run all day show when guests look at the TV.
    const always = new Set(list.filter((c) => c.fromMinute === null).map((c) => c.id)), look = Array.from({ length: 24 }, (_, h) => hours.reduce((n, r) => n + (r.hour === h && always.has(r.id) ? r.stays : 0), 0));
    const most = Math.max(...look), busiest = most >= 20 ? look.indexOf(most) : null, staying = rooms.filter(occupied);
    return {
      campaigns: list.map((c) => {
        const { reached = 0, opened = 0 } = totals.find((v) => v.id === c.id) ?? {}, s = state(c, now);
        const aimed = staying.filter((r) => aimedAt(c, { roomNumber: r.roomNumber, guest: r, groups }, now)).length;
        const days = (now.getTime() - Math.max(c.createdAt.getTime(), c.startDate?.getTime() ?? 0)) / 86400_000;
        return { ...c, state: s, aimed, reached, opened, screens: receipts.find((r) => r.id === c.id)?.screens ?? 0, confirmedAt: receipts.find((r) => r.id === c.id)?.last ?? null, hours: Array.from({ length: 24 }, (_, h) => hours.find((r) => r.id === c.id && r.hour === h)?.stays ?? 0),
          advice: advice({ state: s, days, aimed, reached, opened, tile: c.tile, picture: !!c.image, fromMinute: c.fromMinute, toMinute: c.toMinute, busiest }) };
      }),
      hidden: classes.filter((c) => (c.published as { showAnnouncements?: boolean } | null)?.showAnnouncements === false).map((c) => c.name),
      rooms: rooms.map((r) => r.roomNumber), groups: groups.map((g) => ({ id: g.id, name: g.name })), staying: staying.length, counting: staying.filter((r) => r._count.tvs).length,
    };
  });

  /** A TV says a message has been on its screen. Only a TV the hotel set up counts. */
  app.post("/api/tv/announcement-receipt", {bodyLimit:1024}, async (req,reply)=>{
    if(fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    const parsed=z.strictObject({id:z.string().min(1).max(100),version:instant}).safeParse(req.body);
    if(!parsed.success) return reply.badRequest("Missing message or version");
    const binding=await roomTvFor(db,req);
    if(!binding) return reply.unauthorized("Enrol the TV first");
    if(binding.tv.resetId || !binding.room.isActive) return reply.forbidden("Screen unavailable");
    const {id,version}=parsed.data, at=new Date();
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

  app.post("/api/announcements", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    const b = saved.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (!await picture(b.data.imageId)) return reply.badRequest("Choose a picture from the Media library.");
    const row = await db.announcement.create({ data: b.data });
    req.auditTarget = "/api/announcements/" + row.id;
    return row;
  });
  app.put("/api/announcements/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    const { version: seen, ...body } = z.looseObject({ version: z.unknown().optional() }).catch({ version: undefined }).parse(req.body), version = instant.optional().safeParse(seen);
    const b = saved.safeParse(body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (!version.success) return reply.badRequest("Reload the page and try again.");
    if (!await picture(b.data.imageId)) return reply.badRequest("Choose a picture from the Media library.");
    const id = key(req), { count } = await db.announcement.updateMany({ where: { id, updatedAt: version.data }, data: b.data });
    if (count) return { id };
    return await db.announcement.count({ where: { id } }) ? reply.conflict(STALE) : reply.notFound("It was removed. Reload the page.");
  });
  app.delete("/api/announcements/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    const q = z.object({ version: instant.optional() }).safeParse(req.query);
    if (!q.success) return reply.badRequest("Reload the page and try again.");
    const id = key(req), { count } = await db.announcement.deleteMany({ where: { id, updatedAt: q.data.version } });
    if (!count && await db.announcement.count({ where: { id } })) return reply.conflict(STALE);
    return { message: "Announcement deleted" };
  });
}
