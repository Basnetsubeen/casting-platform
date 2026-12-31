import type { PrismaClient, Room } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAnyPermission, requirePermission } from "../auth.js";
import { fromGuestWifi } from "../guest-network.js";
import { zodMessage } from "../zod-message.js";
import { occupied } from "./occupied.js";
import { roomTvFor } from "./token.js";

/** What a phone's camera can open to call: a call page, or an address or number the phone dials. */
const link = z.string().trim().max(1000).refine((s) => {
  if (!/^[\x21-\x7e]+$/.test(s)) return false;
  try { const u = new URL(s); return u.protocol === "https:" ? !u.username && !u.password : /^(sips?|tel):$/.test(u.protocol) && u.pathname.length > 1; } catch { return false; }
}, "Use a link that starts with https://, sip: or tel:, without a password in it").nullable();
const number = z.string().trim().regex(/^[0-9*#+][0-9*# ()+-]{0,19}$/, "Use a phone number or extension");
const settings = z.strictObject({
  on: z.boolean(), system: z.enum(["3cx", "8x8", "other"]), name: z.string().trim().max(40), link,
  calls: z.enum(["internal", "national", "international"]), note: z.string().trim().max(200),
  numbers: z.array(z.strictObject({ label: z.string().trim().min(1, "Name every number").max(30), number })).max(8),
});
const roomBody = z.strictObject({ number: number.nullable(), /** Left out: what is set stays. */ link: link.optional() });
type Settings = z.infer<typeof settings>;
type Own = { number: string | null; link: string | null; stay: string | null };
const ID = "phones", OFF: Settings = { on: false, system: "3cx", name: "", link: null, calls: "internal", note: "", numbers: [] };
const ownId = (room: Pick<Room, "id">) => "phone-room:" + room.id;

/** Calls through the hotel's own phone system, such as 3CX or 8x8. The room's TV and iPad show how to reach it. The calls and their prices stay with that system. */
export function registerPhones(app: FastifyInstance, db: PrismaClient) {
  const load = async (): Promise<Settings> => ({ ...OFF, ...((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as Partial<Settings> | undefined) });
  const save = (id: string, payload: Settings | Own) => db.siteConfig.upsert({ where: { id }, create: { id, payload }, update: { payload } });
  const ownOf = async (room: Pick<Room, "id">) => (await db.siteConfig.findUnique({ where: { id: ownId(room) } }))?.payload as Own | undefined;

  /** A room's own code belongs to one stay. The next guest sees the hotel's. */
  const ways = async (room: Pick<Room, "id" | "stayId">, { on: _on, ...set }: Settings) => { const own = await ownOf(room), mine = own?.stay === room.stayId ? own.link : null; return { ...set, link: mine ?? set.link, own: !!mine, number: own?.number ?? null }; };

  app.get("/api/phones", { preHandler: requireAnyPermission("guests.manage", "config.manage") }, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const [set, rooms, rows] = await Promise.all([load(), db.room.findMany({ where: { isActive: true, meeting: false }, orderBy: { roomNumber: "asc" } }),
      db.siteConfig.findMany({ where: { id: { startsWith: ownId({ id: "" }) } } })]);
    const own = new Map(rows.map((r) => [r.id, r.payload as Own]));
    // A room's own link can sign a phone in, so it is never sent back.
    return { settings: set, rooms: rooms.map((r) => { const o = own.get(ownId(r)); return { room: r.roomNumber, occupied: occupied(r), number: o?.number ?? null, own: !o?.link ? "none" : o.stay === r.stayId && occupied(r) ? "ready" : "renew" }; }) };
  });

  app.put("/api/phones", { preHandler: requirePermission("config.manage") }, async (req, reply) => {
    const body = settings.safeParse(req.body);
    if (!body.success) return reply.badRequest(zodMessage(body.error));
    await save(ID, body.data);
    return { ok: true };
  });

  app.put("/api/phones/rooms/:room", { preHandler: requireAnyPermission("guests.manage", "config.manage") }, async (req, reply) => {
    const body = roomBody.safeParse(req.body);
    if (!body.success) return reply.badRequest(zodMessage(body.error));
    const room = await db.room.findUnique({ where: { roomNumber: (req.params as { room: string }).room } });
    if (!room) return reply.notFound("There is no such room.");
    const { number, link } = body.data;
    // The stay changes when a guest checks in, so a code made before that would be lost. One made for nobody could reach the wrong guest.
    if (link && !occupied(room)) return reply.conflict("Check the guest in first. A room’s own code belongs to one stay.");
    const old = await ownOf(room);
    await save(ownId(room), link === undefined ? { number, link: old?.link ?? null, stay: old?.stay ?? null } : { number, link, stay: link && room.stayId });
    return { ok: true };
  });

  app.get("/api/tv/phone", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    const found = await roomTvFor(db, req);
    if (!found) return reply.unauthorized("Set up this TV.");
    const set = await load(), { room, tv } = found;
    if (!set.on) return { on: false };
    if (tv.resetId || !occupied(room)) return { on: true, stay: null };
    return { on: true, stay: room.stayId, ...(await ways(room, set)) };
  });
  return {
    /** Null when this room has no way to call. */
    async forRoom(room: Room) {
      const set = await load();
      if (!set.on || !occupied(room)) return null;
      const w = await ways(room, set);
      return w.link || w.numbers.length ? w : null;
    },
  };
}
