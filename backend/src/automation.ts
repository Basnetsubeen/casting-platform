import type { Automation, PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { KIND_IDS, KINDS, LEVELS, type Events, type HotelEvent } from "./events.js";
import { messageFor } from "./guest-services/messages.js";
import { occupied } from "./guest-services/occupied.js";
import { permissionsFor, type Permission } from "./permissions.js";
import { zodMessage } from "./zod-message.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** Older than this and the moment to act has passed. */
const FRESH = 10 * MIN;
/** The same device is never restarted more often, whatever the automations say. */
const RESTART = 6 * HOUR;

const line = (max: number, what: string) => z.string().trim().min(1, `Enter ${what}`).max(max, `Keep it to ${max} characters`).regex(/^[^\p{Cc}]*$/u, "Use one line of plain text");
const minute = z.number().int().min(0).max(1439);
const action = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("isolate"), /** Null: until a person decides under Review. */ minutes: z.number().int().min(5).max(1440).nullable() }),
  z.strictObject({ do: z.literal("restart") }),
  z.strictObject({ do: z.literal("off") }),
  z.strictObject({ do: z.literal("screen"), text: line(300, "the message for the screens"), minutes: z.number().int().min(1).max(720) }),
  z.strictObject({ do: z.literal("message"), title: line(60, "a title for the message"), body: line(500, "the message for guests"), rooms: z.enum(["event", "all"]) }),
  z.strictObject({ do: z.literal("task"), title: line(80, "what staff should do") }),
  z.strictObject({ do: z.literal("email") }),
]);
export type Action = z.infer<typeof action>;
const NEEDS: Record<Action["do"], Permission> = { isolate: "network.manage", restart: "devices.control", off: "devices.control", screen: "content.manage", message: "guests.manage", task: "guests.manage", email: "config.manage" };
const DEVICE = ["threat", "device.unknown"], MANAGED = ["device.offline", "device.online", "device.action", "casting.failed"], ROOM = [...MANAGED, "guest.arrived", "guest.left", "guest.request", "guest.order"], RESTARTS = [...MANAGED, "equipment.down"];

export const ruleSchema = z.strictObject({
  name: line(80, "a name"), on: z.boolean(), trial: z.boolean(),
  when: z.strictObject({
    kind: z.enum(KIND_IDS), level: z.enum(LEVELS).optional(), network: z.string().max(20).optional(), text: z.string().trim().max(80).optional(),
    /** This many, within this many minutes, about the same device or room. */
    count: z.number().int().min(1).max(100), minutes: z.number().int().min(1).max(1440), from: minute.optional(), to: minute.optional(),
  }),
  actions: z.array(action).min(1, "Choose at least one thing to do").max(5),
  cooldown: z.number().int().min(5, "Wait at least 5 minutes before repeating").max(1440), perHour: z.number().int().min(1).max(500),
}).superRefine((r, ctx) => {
  const wrong = (message: string) => ctx.addIssue({ code: "custom", message }), has = (d: Action["do"]) => r.actions.some((a) => a.do === d);
  if ((r.when.from === undefined) !== (r.when.to === undefined)) wrong("Enter both times, or neither.");
  if (new Set(r.actions.map((a) => a.do)).size !== r.actions.length) wrong("Use each action once.");
  if (has("isolate") && !DEVICE.includes(r.when.kind)) wrong("Only a threat or an unknown device can be cut off.");
  if (has("restart") && !RESTARTS.includes(r.when.kind)) wrong("Only a TV, Chromecast or access point event can restart a device.");
  if (has("off") && r.when.kind !== "guest.left") wrong("A TV is only switched off after a check-out.");
  // A big hotel checks hundreds of guests in and out in one hour.
  if (r.perHour > 60 && !r.when.kind.startsWith("guest.")) wrong("Run at most 60 times an hour.");
  if ((has("task") || r.actions.some((a) => a.do === "message" && a.rooms === "event")) && !ROOM.includes(r.when.kind)) wrong("This event has no room, so choose another action.");
});
export type Rule = z.infer<typeof ruleSchema>;
type Ran = { at: number; target: string; title: string; eventId: string };

const targetOf = (e: HotelEvent) => e.device?.mac ?? e.device?.id ?? e.room ?? e.network ?? "";
function matches({ when: w }: Rule, e: HotelEvent) {
  if (e.kind !== w.kind || (w.level && LEVELS.indexOf(e.level) < LEVELS.indexOf(w.level)) || (w.network && e.network !== w.network)) return false;
  if (w.text && !`${e.title} ${e.detail ?? ""}`.toLowerCase().includes(w.text.toLowerCase())) return false;
  if (w.from === undefined || w.to === undefined) return true;
  const d = new Date(e.at), m = d.getHours() * 60 + d.getMinutes();
  return w.from < w.to ? m >= w.from && m < w.to : m >= w.from || m < w.to;
}
/** Which events set it off, given what it already did. Judged only by when things happened, so a restart or a late answer changes nothing. */
export function simulate(r: Rule, events: HotelEvent[], before: Ran[] = []): (Ran & { event: HotelEvent })[] {
  const hits = events.filter((e) => matches(r, e)), out: (Ran & { event: HotelEvent })[] = [];
  for (const event of hits) {
    const target = targetOf(event), start = event.at - r.when.minutes * MIN, ran = [...before, ...out];
    const seen = hits.reduce((n, e) => n + (e.at > start && e.at <= event.at && targetOf(e) === target ? (e.first !== undefined && e.first > start ? (e.count ?? 1) : 1) : 0), 0);
    if (seen < r.when.count || ran.some((x) => x.eventId === event.id || (x.target === target && Math.abs(event.at - x.at) < r.cooldown * MIN)) || ran.filter((x) => Math.abs(event.at - x.at) < HOUR).length >= r.perHour) continue;
    out.push({ at: event.at, target, title: event.title, eventId: event.id, event });
  }
  return out;
}

export interface Hands {
  isolate: (mac: string, minutes: number | null, name: string) => Promise<void>;
  /** What the device answered. Throws when it could not. */
  restart: (id: string) => Promise<string>;
  /** An access point, through the switch socket that powers it. */
  power: (id: string) => Promise<string>;
  /** Every TV of an empty room. Throws when one may still be on. */
  off: (room: string) => Promise<string>;
  email: (subject: string, lines: string[]) => Promise<boolean>;
}
type Result = { do: Action["do"] | null; ok: boolean; text: string };

export function registerAutomation(app: FastifyInstance, db: PrismaClient, events: Events, hands: Hands, clock = Date.now) {
  const ruleOf = (a: Automation): Rule => ({ name: a.name, on: a.on, trial: a.trial, when: a.when as Rule["when"], actions: a.actions as Action[], cooldown: a.cooldown, perHour: a.perHour });

  async function act(a: Action, r: Rule, e: HotelEvent): Promise<string> {
    const no = (text: string): never => { throw new Error(text); };
    const room = async () => (e.room ? await db.room.findUnique({ where: { roomNumber: e.room } }) : null) ?? no("This device is not in a room.");
    switch (a.do) {
      case "isolate": {
        const mac = e.device?.mac ?? no("The device is no longer connected.");
        // Cutting off the target of an attack would finish the attacker's work.
        if (!e.outgoing) no("Not cut off, because this device was the target.");
        await hands.isolate(mac, a.minutes, r.name);
        return a.minutes === null ? "Cut off until someone decides under Review." : `Cut off for ${a.minutes} minutes.`;
      }
      case "restart": {
        const id = e.device?.id ?? no("The device was removed.");
        const recent = await db.automationRun.findMany({ where: { target: targetOf(e), at: { gt: new Date(e.at - RESTART) }, state: { not: "TRIAL" } }, select: { results: true } });
        if (recent.some((x) => (x.results as Result[]).some((y) => y.do === "restart"))) no("Not restarted again. It was tried in the last six hours.");
        return e.kind === "equipment.down" ? hands.power(id) : hands.restart(id);
      }
      case "off": {
        const r = await room();
        if (occupied(r)) no("Left on, because a guest is checked in.");
        return hands.off(r.roomNumber);
      }
      case "screen": {
        const now = clock(), old = (await db.siteConfig.findUnique({ where: { id: "screen-alert" } }))?.payload as { until?: string } | undefined;
        if (old?.until && Date.parse(old.until) > now) no("Another urgent message is already showing.");
        const payload = { text: a.text, until: new Date(now + a.minutes * MIN).toISOString() };
        await db.siteConfig.upsert({ where: { id: "screen-alert" }, create: { id: "screen-alert", payload }, update: { payload } });
        return `Showing on every lobby screen for ${a.minutes} minutes.`;
      }
      case "message": {
        const rooms = (a.rooms === "event" ? [await room()] : await db.room.findMany({ where: { isActive: true } })).filter(occupied);
        if (!rooms.length) no("No guest is checked in.");
        await db.roomMessage.createMany({ data: rooms.map((x) => messageFor(x, a, "Hotel")) });
        return `Sent to ${rooms.length} ${rooms.length === 1 ? "room" : "rooms"}.`;
      }
      case "task": {
        const { count } = await db.roomRequest.createMany({ data: [{ roomId: (await room()).id, title: a.title, source: "automation" }], skipDuplicates: true });
        return count ? "Added to the staff list." : "It was already on the staff list.";
      }
      case "email": {
        // No room of a guest and no device of a guest ever goes into an email.
        const hidden = e.guest || e.product === "guests";
        if (!(await hands.email(r.name, [e.title, ...(hidden ? [] : [e.detail ?? "", e.room ? `Room ${e.room}` : ""]), new Date(e.at).toLocaleString("en-GB")].filter(Boolean)))) no("The email could not be sent. Check the mail settings.");
        return "Email sent.";
      }
    }
  }

  let started = false;
  async function round() {
    const now = clock();
    // It may have worked before the restart, so it is never tried again.
    if (!started) await db.automationRun.updateMany({ where: { state: "RUNNING" }, data: { state: "FAILED", results: [{ do: null, ok: false, text: "The server restarted while this was running." }] } });
    started = true;
    const all = await db.automation.findMany({ where: { on: true } });
    if (!all.length) return;
    const rules = all.map((a) => ({ a, r: ruleOf(a) })), longest = Math.max(...rules.map(({ r }) => r.when.minutes)) * MIN + FRESH;
    const { events: seen } = await events.read({ from: now - longest, to: now, kinds: [...new Set(rules.map(({ r }) => r.when.kind))] });
    const runs = await db.automationRun.findMany({ where: { automationId: { in: all.map((a) => a.id) }, at: { gt: new Date(now - DAY - FRESH) } }, select: { automationId: true, eventId: true, at: true, target: true, title: true } });
    for (const { a, r } of rules) {
      const before = runs.filter((x) => x.automationId === a.id).map((x) => ({ ...x, at: +x.at }));
      for (const hit of simulate(r, seen.filter((e) => e.at >= +a.since), before)) {
        if (hit.at < now - FRESH) continue;
        // Written down first. If two processes see it, only one gets the row.
        const row = await db.automationRun.create({ data: { automationId: a.id, eventId: hit.eventId, target: hit.target, title: hit.title.slice(0, 300), at: new Date(hit.at), state: r.trial ? "TRIAL" : "RUNNING", results: [] } }).catch((error) => { if (["P2002", "P2003"].includes((error as { code?: string }).code ?? "")) return null; throw error; });
        if (!row || r.trial) continue;
        const results: Result[] = [];
        for (const x of r.actions) {
          try { results.push({ do: x.do, ok: true, text: await act(x, r, hit.event) }); }
          catch (error) { results.push({ do: x.do, ok: false, text: ((error as Error).message || "It did not work.").slice(0, 300) }); }
        }
        await db.automationRun.updateMany({ where: { id: row.id }, data: { state: results.every((x) => x.ok) ? "DONE" : "FAILED", results } });
        app.log.info({ automation: a.id, results: results.map((x) => ({ do: x.do, ok: x.ok })) }, "automation ran");
      }
    }
  }
  let busy: Promise<void> | null = null, timer: NodeJS.Timeout | undefined, pruned = 0;
  const run = () => (busy ??= round().catch((error) => app.log.error({ error }, "automations failed")).finally(() => { busy = null; }));

  const it = { preHandler: requirePermission("config.manage") }, root = "/api/ops/automations", key = (req: { params: unknown }) => (req.params as { id: string }).id;
  /** An automation may never do or see more than the person who wrote it. */
  const beyond = (role: Parameters<typeof permissionsFor>[0], r: Rule) => { const mine = permissionsFor(role); return [KINDS[r.when.kind], ...r.actions.map((a) => NEEDS[a.do])].some((p) => !mine.includes(p)); };
  const saving = async <T,>(reply: FastifyReply, work: () => Promise<T>) => {
    try { return await work(); } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "P2002") return reply.conflict("That name is already used.");
      if (code === "P2025") return reply.notFound("It was removed. Reload the page.");
      throw e;
    }
  };
  const parse = (body: unknown) => { const p = ruleSchema.safeParse(body); return p.success ? { rule: p.data } : { error: zodMessage(p.error) }; };
  const FORBIDDEN = "Your role can’t do everything in this automation yourself, so you can’t save it.";

  app.get(root, it, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const now = clock(), mine = permissionsFor(req.account!.role), all = await db.automation.findMany({ orderBy: { name: "asc" }, include: { runs: { orderBy: { at: "desc" }, take: 1 } } });
    const counts = await db.automationRun.groupBy({ by: ["automationId"], where: { at: { gt: new Date(now - DAY) } }, _count: true });
    return { kinds: KIND_IDS.filter((k) => mine.includes(KINDS[k])), can: (Object.keys(NEEDS) as Action["do"][]).filter((d) => mine.includes(NEEDS[d])), items: all.map((a) => ({ id: a.id, ...ruleOf(a), updatedBy: a.updatedBy, day: counts.find((c) => c.automationId === a.id)?._count ?? 0, last: a.runs[0] ?? null })) };
  });
  app.get(root + "/runs", it, async (_req, reply) => reply.header("Cache-Control", "no-store").send(await db.automationRun.findMany({ orderBy: { at: "desc" }, take: 200, include: { automation: { select: { name: true } } } })));
  app.post(root + "/preview", it, async (req, reply) => {
    const { rule, error } = parse(req.body);
    if (!rule) return reply.badRequest(error);
    if (beyond(req.account!.role, rule)) return reply.forbidden(FORBIDDEN);
    const now = clock(), { events: seen, missing } = await events.read({ from: now - 7 * DAY, to: now, kinds: [rule.when.kind] });
    return { days: 7, missing, matched: seen.filter((e) => matches(rule, e)).length, runs: simulate(rule, seen).reverse().slice(0, 50).map(({ at, title, event }) => ({ at, title, room: event.room })) };
  });
  app.post(root, it, async (req, reply) => {
    const { rule, error } = parse(req.body);
    if (!rule) return reply.badRequest(error);
    if (beyond(req.account!.role, rule)) return reply.forbidden(FORBIDDEN);
    if ((await db.automation.count()) >= 50) return reply.badRequest("Use at most 50 automations.");
    return saving(reply, async () => reply.code(201).send(await db.automation.create({ data: { ...rule, since: new Date(clock()), updatedBy: req.account!.username } })));
  });
  app.put(root + "/:id", it, async (req, reply) => {
    const { rule, error } = parse(req.body);
    if (!rule) return reply.badRequest(error);
    if (beyond(req.account!.role, rule)) return reply.forbidden(FORBIDDEN);
    return saving(reply, () => db.automation.update({ where: { id: key(req) }, data: { ...rule, since: new Date(clock()), updatedBy: req.account!.username } }));
  });
  app.delete(root + "/:id", it, async (req, reply) => { await db.automation.deleteMany({ where: { id: key(req) } }); return reply.code(204).send(); });

  app.addHook("onClose", async () => { clearInterval(timer); await busy; });
  return { run, start: () => { timer = setInterval(() => {
    void run();
    if (clock() - pruned > DAY) { pruned = clock(); void db.automationRun.deleteMany({ where: { at: { lt: new Date(pruned - 90 * DAY) } } }).catch(() => {}); }
  }, 10_000); timer.unref(); } };
}
