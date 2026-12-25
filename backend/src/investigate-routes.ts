import { BlockList, isIPv4 } from "node:net";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { askClaude, assistantOn, type History } from "./assistant.js";
import { requireAnyPermission } from "./auth.js";
import type { Events, Kind } from "./events.js";
import { causesSample, type Causes } from "./fleet/causes.js";
import { answer, investigate, pathOf, type Facts, type Gear, type Line, type Link, type Misplaced, type Place, type Thing } from "./investigate.js";
import { permissionsFor, type Role } from "./permissions.js";

type Device = { id: string; name: string; kind: string; platform: string; brand?: string; model?: string; firmware?: string; castBuiltIn?: boolean; roomNumber?: string; ip: string; mac?: string;
  state: { status: Thing["status"]; lastSeen?: string; checks: { id: string; ok: boolean | null }[]; nowPlaying?: unknown; wifiSignal?: number | null } };
type Plan = { ports: { portId: string; role: string; name?: string; subnet?: string; tags?: { id: number; subnet: string; name?: string }[] }[] };
/** One five minutes of a line: when, ms, lost %, bytes in, bytes out. */
type Reading = [number, number | null, number | null, number?, number?];
export interface Sources {
  devices: () => Promise<Device[]>; equipment: () => Promise<{ items: { id: string; name: string; kind: string; status: string; since?: number; issues: { text: string }[] }[]; links: Link[] }>;
  where: (macs: string[]) => Promise<Record<string, Place>>; places: () => Promise<{ wrong: Misplaced[] }>; gateway: () => Promise<{ config: Plan }>; lines: () => Promise<{ lines: { id: string; day: Reading[] }[] }>; events: Events["read"];
}
const STEP = 5 * 60_000, HOUR = 3_600_000, FRESH = 5_000, EACH = 20, DAILY = 200, median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? null;
/** Settings that can break a device or a line. */
const TOUCHES = /^\/api\/(network|dm|tv|admin\/iptv|headend|security|wifi|portal|meeting-rooms|schedules)\b/;

export function networksOf(plan: Plan) {
  return plan.ports.filter((p) => p.role !== "WAN").flatMap((p) => (p.tags?.length ? p.tags.map((t) => ({ id: "vlan" + t.id, name: t.name || "VLAN " + t.id, subnet: t.subnet as string | undefined })) : [{ id: p.portId, name: p.name || "Port " + p.portId.replace("port", ""), subnet: p.subnet }]));
}
/** How a line does now, against its own usual day. Only five minutes that are over count. */
export function lineNow(id: string, name: string, day: Reading[], now: number): Line {
  const last = day.filter(([at, , lost]) => at + STEP <= now && lost !== null).at(-1), usual = median(day.flatMap(([, ms]) => (ms === null ? [] : [ms])));
  if (!last || now - last[0] > 4 * STEP) return { id, name, state: "unknown", lost: null, ms: null, usual };
  const [, ms, lost] = last, slow = lost! > 2 || (ms !== null && usual !== null && ms > Math.max(usual * 3, usual + 40));
  return { id, name, state: lost! >= 50 ? "down" : slow ? "slow" : "up", lost, ms, usual };
}

export function registerInvestigate(app: FastifyInstance, db: PrismaClient, from: Sources, clock = Date.now) {
  async function read(): Promise<Facts> {
    const now = clock(), or = <T,>(what: string, work: Promise<T>): Promise<T | null> => work.catch((error) => { app.log.debug({ error }, what + " could not be read for the investigation"); return null; });
    const [devices, equipment, plan, lines, alerts, changes, places] = await Promise.all([or("devices", from.devices()), or("equipment", from.equipment()), or("the gateway", from.gateway()), or("lines", from.lines()),
      or("alerts", db.alert.findMany({ where: { clearedAt: null }, orderBy: { openedAt: "asc" }, take: 500 })), or("changes", from.events({ from: now - 26 * HOUR, to: now, kinds: ["change"] })), or("wrong rooms", from.places())]);
    const macs = (devices ?? []).flatMap((d) => (d.mac ? [d.mac.toUpperCase()] : [])), chunks = Array.from({ length: Math.ceil(macs.length / 400) }, (_, i) => macs.slice(i * 400, i * 400 + 400));
    const where = equipment && (equipment.items.length ? await or("sockets", Promise.all(chunks.map(from.where)).then((all) => Object.assign({}, ...all) as Record<string, Place>)) : {});
    const nets = plan ? networksOf(plan.config) : [], ranges = nets.flatMap((n) => { const [base, bits] = n.subnet?.split("/") ?? []; if (!base || !isIPv4(base)) return []; const list = new BlockList(); list.addSubnet(base, Number(bits)); return [{ id: n.id, list }]; });
    const names = new Map((plan?.config.ports ?? []).map((p) => [p.portId, p.name]));
    return {
      now, places: places && places.wrong, networks: Object.fromEntries(nets.map((n) => [n.id, n.name])), where,
      devices: devices && devices.map((d): Thing => ({ id: d.id, name: d.name, kind: d.platform === "chromecast" ? "cast" : "tv", room: d.roomNumber ?? null, mac: d.mac?.toUpperCase() ?? null, network: isIPv4(d.ip) ? ranges.find((r) => r.list.check(d.ip))?.id ?? null : null,
        model: [d.brand, d.model].filter(Boolean).join(" ") || null, firmware: d.firmware ?? null, status: d.state.status, since: d.state.lastSeen ? Date.parse(d.state.lastSeen) : null, wifi: d.state.wifiSignal ?? null, playing: !!d.state.nowPlaying, failing: d.state.checks.filter((c) => c.ok === false).map((c) => c.id) })),
      equipment: equipment && { items: equipment.items.map((i): Gear => ({ id: i.id, name: i.name, kind: i.kind, status: i.status, since: i.since ?? null, issues: i.issues.map((x) => x.text) })), links: equipment.links },
      lines: lines && lines.lines.map((l) => lineNow(l.id, names.get(l.id) || "Internet (port " + l.id.replace("port", "") + ")", l.day, now)),
      alerts: alerts && alerts.map((a) => ({ id: a.id, kind: a.kind, severity: a.severity, title: a.title, detail: a.detail, at: +a.openedAt, page: a.page })),
      before: changes && changes.events.filter((e) => e.change && e.change.status < 400 && TOUCHES.test(e.change.route)).map((e) => ({ id: e.id, at: e.at, what: `${e.change!.method} ${e.change!.route}`, target: e.change!.target, by: e.change!.user })),
    };
  }
  // Many screens ask at once, and each answer takes six reads.
  let kept: { at: number; facts: Promise<Facts> } | undefined;
  const facts = () => { if (!kept || clock() - kept.at >= FRESH) kept = { at: clock(), facts: read() }; return kept.facts; };
  /** Leaves out what this role may not see anywhere else. */
  async function seenBy(role: Role): Promise<Facts> {
    const f = await facts(), mine = permissionsFor(role), see = mine.includes("devices.view"), net = mine.includes("network.manage");
    return { ...f, devices: see ? f.devices : null, where: see ? f.where : null, places: see ? f.places : null, equipment: see ? f.equipment : null, networks: net ? f.networks : {}, lines: net ? f.lines : null, alerts: mine.includes("system.view") ? f.alerts : null, before: mine.includes("users.manage") ? f.before : null };
  }
  const anyone = requireAnyPermission("devices.view", "network.manage", "system.view");

  app.get("/api/ops/investigate", { preHandler: anyone }, async (req, reply) => {
    const f = await seenBy(req.account!.role), { cases, ...rest } = investigate(f), room = new Map((f.devices ?? []).map((d) => [d.id, d]));
    return reply.header("Cache-Control", "no-store").send({ at: f.now, ...rest, assistant: assistantOn(), lines: f.lines, equipment: f.equipment && f.equipment.items.map(({ id, name, kind, status, since }) => ({ id, name, kind, status, since })), cases: cases.map((c) => ({ ...c, devices: c.devices.map((id) => { const d = room.get(id)!; return { id, name: d.name, room: d.room, status: d.status }; }) })) });
  });

  app.get("/api/ops/investigate/path", { preHandler: requireAnyPermission("devices.view") }, async (req, reply) => {
    const q = z.object({ device: z.string().min(1).max(100) }).safeParse(req.query);
    if (!q.success) return reply.badRequest("Name a device");
    const hops = pathOf(await seenBy(req.account!.role), q.data.device);
    return hops ? reply.header("Cache-Control", "no-store").send(hops) : reply.notFound("That device is not known here");
  });

  let asked: { by: string; at: number }[] = []; // shortcut: counted in this process, move to the database when a hotel runs more than one.
  app.post("/api/ops/ask", { preHandler: anyone }, async (req, reply) => {
    const body = z.strictObject({ question: z.string().trim().min(3, "Ask a longer question").max(300), deeper: z.boolean().optional() }).safeParse(req.body);
    if (!body.success) return reply.badRequest("Ask a question of 3 to 300 characters");
    const { question, deeper } = body.data, role = req.account!.role, f = await seenBy(role);
    if (!deeper) return answer(f, question);
    if (!assistantOn()) return reply.conflict("Claude is off for this hotel. The answers here don’t need it.");
    const now = clock(), by = req.account!.id;
    asked = asked.filter((a) => now - a.at < 24 * HOUR);
    if (asked.filter((a) => a.by === by && now - a.at < HOUR).length >= EACH) return reply.tooManyRequests(`You can ask Claude ${EACH} questions an hour.`);
    if (asked.length >= DAILY) return reply.tooManyRequests("This hotel reached today’s limit for Claude.");
    asked.push({ by, at: now });
    const mine = permissionsFor(role), kinds = ([["device.offline", "devices.view"], ["device.online", "devices.view"], ["casting.failed", "devices.view"], ["equipment.down", "devices.view"], ["equipment.up", "devices.view"], ["equipment.restarted", "devices.view"], ["line.down", "network.manage"], ["line.up", "network.manage"], ["threat", "network.manage"], ["change", "users.manage"]] as const).filter(([, p]) => mine.includes(p)).map(([k]): Kind => k);
    const history: History = {
      events: async (hours, room) => (await from.events({ from: now - hours * HOUR, to: now, kinds })).events.filter((e) => !room || e.room?.toLowerCase() === room.toLowerCase()).reverse().map((e) => ({ kind: e.kind, minutesAgo: Math.round((now - e.at) / 60_000), room: e.room ?? null })),
      line: async (id) => { const day = (await from.lines()).lines.find((l) => l.id === id)?.day ?? []; return Array.from({ length: 24 }, (_, h) => { const own = day.filter(([at]) => Math.floor((now - at) / HOUR) === h), ms = own.flatMap((r) => (r[1] === null ? [] : [r[1]])), lost = own.flatMap((r) => (r[2] === null ? [] : [r[2]])); return { hoursAgo: h, ms: ms.length ? Math.round(median(ms)!) : null, lostPercent: lost.length ? Math.round(lost.reduce((a, b) => a + b, 0) / lost.length) : null }; }); },
    };
    return askClaude(f, question, history, (reason) => req.log.warn({ reason }, "Claude gave no answer"));
  });
  /** What the hub is told. Nothing when neither devices nor alerts could be read, because silence is not good news. */
  return async (): Promise<Causes | undefined> => { const f = await facts(); return f.devices || f.alerts ? causesSample(investigate(f), f.now) : undefined; };
}
