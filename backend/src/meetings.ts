import type { Meeting, PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { eventStay } from "./meeting-casting.js";
import { noCodesIn } from "./links.js";
import { kbps } from "./wifi-schema.js";
import { DuplicateCodeError } from "./wifi-store.js";
import { generateCode, normalizeCode, type WifiCode, type WifiPlan } from "./wifi.js";
import { zodMessage } from "./zod-message.js";

const MIN = 60_000, DAY = 1440 * MIN, STEP = 15 * MIN;
const time = z.iso.datetime({ offset: true }).transform((v) => new Date(v));
const body = z.strictObject({
  title: z.string().trim().min(1, "Give the event a name").max(80), place: z.string().trim().max(80),
  startsAt: time, endsAt: time, openMinutes: z.number().int().min(0).max(1440),
  planId: z.string().min(1, "Choose a plan").max(64), areaIds: z.array(z.string().max(64)).max(50), devices: z.number().int().min(1, "At least one device").max(5000), onScreens: z.boolean(),
  /** Meeting rooms whose screens people at this event can cast to. */
  castRooms: z.array(z.string().max(64)).max(50).default([]),
  /** Null follows the plan. */
  downKbps: kbps.nullable().default(null), upKbps: kbps.nullable().default(null),
  /** Text people can remember. Fixed once the event exists, because it may be printed already. */
  code: z.string().transform(normalizeCode).pipe(z.string().regex(/^[A-Z0-9]{6,20}$/, "Use 6 to 20 letters and numbers for the code")).optional(),
}).refine((b) => b.endsAt > b.startsAt, "The end must be after the start").refine((b) => +b.endsAt - +b.startsAt <= 31 * DAY, "An event can last at most 31 days");
const range = z.object({ from: time, to: time }).refine((q) => q.from < q.to && +q.to - +q.from <= 100 * DAY, "Choose a time of at most 100 days");
type Line = { tests: { down: number | null }[] };

/** What the lobby screens may show: events still to end today. Never a code. */
export async function eventsToday(db: PrismaClient, now: Date) {
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const rows = await db.meeting.findMany({ where: { onScreens: true, endsAt: { gt: now }, startsAt: { lt: end } }, orderBy: { startsAt: "asc" }, take: 12 });
  return rows.map(({ title, place, startsAt, endsAt }) => ({ title, place, startsAt, endsAt }));
}

/** Conferences and parties: each has its own Wi-Fi code that opens and closes with it. */
export function registerMeetings(app: FastifyInstance, db: PrismaClient, lines: () => Promise<Line[]>, clock = Date.now, moved: () => Promise<void> = async () => {}) {
  const desk = { preHandler: requirePermission("guests.manage") };
  const idOf = (req: { params: unknown }) => (req.params as { id: string }).id;
  const opens = (m: { startsAt: Date; openMinutes: number }) => new Date(+m.startsAt - m.openMinutes * MIN);
  const speed = (c: WifiCode | undefined, plans: Map<string, WifiPlan>) => (c && !c.revokedAt ? c.downKbps ?? plans.get(c.planId)?.downKbps ?? 0 : 0) / 1000;

  async function views(rows: Meeting[], near: Meeting[] = rows) {
    const [codes, plans, active] = await Promise.all([app.wifi.codesById([...new Set([...rows, ...near].map((m) => m.codeId))]), app.wifi.listPlans(), app.wifi.activeSessions()]);
    const code = new Map(codes.map((c) => [c.id, c])), plan = new Map(plans.map((p) => [p.id, p])), online = new Map<string, number>();
    for (const s of active) if (s.codeId) online.set(s.codeId, (online.get(s.codeId) ?? 0) + 1);
    const want = (m: Meeting) => (code.get(m.codeId)?.maxDevices ?? 0) * speed(code.get(m.codeId), plan);
    // Need only peaks when something starts.
    const together = (list: Meeting[], at: Date) => list.filter((o) => o.startsAt <= at && o.endsAt > at).reduce((n, o) => n + want(o), 0);
    return rows.map((m) => {
      const c = code.get(m.codeId), areas = c?.areaIds ?? [], same = near.filter((o) => o.id !== m.id && o.startsAt < m.endsAt && o.endsAt > m.startsAt);
      return { ...m, code: c?.code ?? null, planId: c?.planId ?? "", areaIds: areas, devices: c?.maxDevices ?? 0, downKbps: c?.downKbps ?? null, upKbps: c?.upKbps ?? null, closed: !c || !!c.revokedAt, online: online.get(m.codeId) ?? 0,
        clashes: same.filter((o) => code.get(o.codeId)?.areaIds.some((a) => areas.includes(a))).map((o) => o.title), wantMbps: Math.round(want(m) + Math.max(0, ...[m, ...same].filter((x) => x.startsAt >= m.startsAt).map((x) => together(same, x.startsAt)))) };
    });
  }
  const around = (from: Date, to: Date) => db.meeting.findMany({ where: { startsAt: { lt: to }, endsAt: { gt: from } }, orderBy: [{ startsAt: "asc" }, { id: "asc" }], take: 1000 });
  const one = async (m: Meeting) => (await views([m], await around(m.startsAt, m.endsAt)))[0];
  /** Something staff can fix, or null. */
  const wrong = async (b: z.infer<typeof body>, own?: string) => {
    if (b.castRooms.length) {
      const rooms = await db.room.findMany({ where: { id: { in: b.castRooms }, meeting: true }, select: { id: true, roomNumber: true } });
      if (rooms.length !== new Set(b.castRooms).size) return "Choose meeting rooms that exist";
      const booked = await db.meeting.findFirst({ where: { id: { not: own }, castRooms: { hasSome: b.castRooms }, startsAt: { lt: b.endsAt }, endsAt: { gt: b.startsAt } } });
      if (booked) return `“${booked.title}” already casts to ${rooms.find((r) => booked.castRooms.includes(r.id))!.roomNumber} at that time`;
    }
    const [plan, areas] = await Promise.all([app.wifi.getPlan(b.planId), app.wifi.areas()]);
    return !plan?.active ? "Choose a plan that is on" : b.areaIds.some((a) => !areas.some((v) => v.id === a)) ? "Choose areas that exist"
      : noCodesIn(areas, b.areaIds) ? `Guests in ${noCodesIn(areas, b.areaIds)!.name} can’t type a code. Switch access codes on there first.` : null;
  };
  const wifi = (b: z.infer<typeof body>) => ({ planId: b.planId, areaIds: b.areaIds, maxDevices: b.devices, downKbps: b.downKbps, upKbps: b.upKbps, validFrom: opens(b), validUntil: b.endsAt, note: b.title });
  const row = ({ title, place, startsAt, endsAt, openMinutes, onScreens, castRooms }: z.infer<typeof body>) => ({ title, place, startsAt, endsAt, openMinutes, onScreens, castRooms });

  app.get("/api/meetings", desk, async (req, reply) => {
    const q = range.safeParse(req.query);
    if (!q.success) return reply.badRequest(zodMessage(q.error));
    const [rows, tested] = await Promise.all([around(q.data.from, q.data.to), lines().catch(() => [])]);
    // The last speed that was measured on each line. Null when none was, so nobody reads a guess as a fact.
    const down = tested.flatMap((l) => l.tests.filter((t) => t.down !== null).slice(-1).map((t) => t.down!));
    return { events: await views(rows), lineMbps: down.length ? Math.round(down.reduce((a, b) => a + b, 0)) : null };
  });
  app.post("/api/meetings", desk, async (req, reply) => {
    const b = body.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    const problem = await wrong(b.data), createdBy = req.account!.username;
    if (problem) return reply.badRequest(problem);
    for (let attempt = 0; attempt < 5; attempt++) {
      let code: WifiCode;
      try { [code] = await app.wifi.createCodes([b.data.code ?? generateCode(undefined, await app.roomWifi?.codeLength())], { kind: "SHARED", createdBy, ...wifi(b.data) }); } catch (error) {
        if (!(error instanceof DuplicateCodeError)) throw error;
        if (b.data.code) return reply.conflict("That code is already in use. Choose another.");
        continue;
      }
      try { return reply.code(201).send(await one(await db.meeting.create({ data: { ...row(b.data), codeId: code.id, createdBy } }))); }
      catch (error) { await app.wifi.updateCode(code.id, { revokedAt: new Date(clock()) }); throw error; }
    }
    return reply.conflict("Couldn’t make a new code. Try again.");
  });
  app.put("/api/meetings/:id", desk, async (req, reply) => {
    const b = body.safeParse(req.body), m = await db.meeting.findUnique({ where: { id: idOf(req) } });
    if (!m) return reply.notFound("That event was removed. Reload the page.");
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    const problem = await wrong(b.data, m.id);
    if (problem) return reply.badRequest(problem);
    const next = await db.meeting.update({ where: { id: m.id }, data: row(b.data) });
    await app.wifi.updateCode(m.codeId, wifi(b.data));
    // Everyone already online follows: the new end and the new speed.
    const plan = (await app.wifi.getPlan(b.data.planId))!;
    for (const s of await app.wifi.activeByCode(m.codeId)) await app.wifi.updateSession(s.id, { expiresAt: b.data.endsAt, downKbps: b.data.downKbps ?? plan.downKbps, upKbps: b.data.upKbps ?? plan.upKbps });
    // Phones already casting follow the new end too.
    await db.castSession.updateMany({ where: { stayId: eventStay(m.id), status: "ACTIVE" }, data: { expiresAt: b.data.endsAt } });
    await moved();
    app.reconciler.kick();
    return one(next);
  });
  app.delete("/api/meetings/:id", desk, async (req, reply) => {
    const m = await db.meeting.findUnique({ where: { id: idOf(req) } });
    if (!m) return reply.notFound("That event was removed. Reload the page.");
    await app.wifi.updateCode(m.codeId, { revokedAt: new Date(clock()) });
    await db.meeting.delete({ where: { id: m.id } });
    await moved();
    app.reconciler.kick();
    return reply.code(204).send();
  });
  app.get("/api/meetings/:id/report", desk, async (req, reply) => {
    const m = await db.meeting.findUnique({ where: { id: idOf(req) } });
    if (!m) return reply.notFound("That event was removed. Reload the page.");
    const now = clock(), used = (await db.wifiSession.findMany({ where: { codeId: m.codeId }, select: { mac: true, startedAt: true, endedAt: true, bytesDown: true, bytesUp: true } })).map((s) => ({ mac: s.mac, from: +s.startedAt, to: s.endedAt ? +s.endedAt : now, bytes: Number(s.bytesDown + s.bytesUp) }));
    // Leaving at the moment another arrives is not both at once.
    let here = 0, peak = 0;
    for (const [, step] of used.flatMap((s) => [[s.from, 1], [s.to, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1])) { here += step; peak = Math.max(peak, here); }
    const end = Math.min(now, +m.endsAt), online: [number, number][] = [];
    for (let at = Math.floor(+opens(m) / STEP) * STEP; at <= end && online.length < 3000; at += STEP) online.push([at, new Set(used.filter((s) => s.from <= at && s.to > at).map((s) => s.mac)).size]);
    const cast = await db.castSession.findMany({ where: { stayId: eventStay(m.id) }, distinct: ["guestDeviceId"], select: { id: true } });
    return { cast: cast.length, devices: new Set(used.map((s) => s.mac)).size, signIns: used.length, peak, bytes: used.reduce((n, s) => n + s.bytes, 0), online };
  });
}
