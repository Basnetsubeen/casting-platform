import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { permissionsFor, type Permission } from "./permissions.js";
import { neighbours, planShape, strangers, type Plan } from "./rating.js";
import { zodMessage } from "./zod-message.js";

export const LEVELS = ["info", "low", "medium", "high", "critical"] as const;
export type Level = (typeof LEVELS)[number];
export type Product = "security" | "gateway" | "tv" | "casting" | "guests" | "system";
/** Everything that can happen, from every product, and who may see it. */
export const KINDS = {
  alert: "system.view", "alert.cleared": "system.view", threat: "network.manage", "device.unknown": "network.manage", "wifi.stranger": "network.manage", "line.down": "network.manage", "line.up": "network.manage", "equipment.down": "devices.view", "equipment.up": "devices.view", "equipment.restarted": "devices.view",
  "device.offline": "devices.view", "device.online": "devices.view", "device.action": "devices.view", "casting.failed": "devices.view", "guest.arrived": "guests.manage", "guest.left": "guests.manage", "guest.request": "guests.manage", "guest.order": "guests.manage",
  "signin.failed": "network.manage", change: "users.manage",
} as const satisfies Record<string, Permission>;
export type Kind = keyof typeof KINDS;
export const KIND_IDS = Object.keys(KINDS) as [Kind, ...Kind[]];

export interface HotelEvent {
  id: string; at: number; kind: Kind; product: Product; level: Level; title: string; detail?: string; room?: string; network?: string;
  device?: { mac?: string; id?: string; name?: string; ip?: string };
  /** The device on our side started it. False when it was the target. */
  outgoing?: boolean;
  /** On a guest network, so the device is only ever used to act on, never shown. */
  guest?: boolean;
  /** How often, for what is counted instead of listed. */
  count?: number; first?: number; change?: { user: string; method: string; route: string; target: string | null; status: number };
}

type DmEvent = { id: string; at: string; deviceId?: string; level: "info" | "warn" | "error"; type: string; message: string };
type DmDevice = { id: string; name: string; platform: string; castBuiltIn?: boolean; roomNumber?: string; mac?: string };
type Gear = { id: string; at: number; kind: "down" | "up" | "restarted"; equipment: string; name: string; minutes?: number };
type Stranger = { id: string; at: number; kind: "copy" | "plugged"; name: string; near: string[] };
type Line = { id: string; day: (number | null)[][] };
export interface EventSources {
  security: (path: string) => Promise<unknown>; gateway: (path?: string) => Promise<unknown>; lines: () => Promise<{ lines: Line[] }>;
  devices: () => Promise<DmDevice[]>; deviceEvents: () => Promise<DmEvent[]>; equipment: () => Promise<Gear[]>; air: () => Promise<Stranger[]>;
}
const threatRow = z.looseObject({ sid: z.number(), at: z.number(), last: z.number(), count: z.number(), title: z.string(), category: z.string(), severity: z.string(), blocked: z.boolean(), outgoing: z.boolean(), network: z.string(),
  device: z.looseObject({ ip: z.string(), mac: z.string().nullish() }), remote: z.string(), port: z.number().nullable(), host: z.string().nullish() });
const SEVERITY: Record<string, Level> = { critical: "critical", major: "high", high: "high", minor: "medium", medium: "medium", low: "low", informational: "info" };
const STEP = 5 * 60_000, MAX = 1000, DAY = 86_400_000;

/** A line is down when half of its checks failed for five minutes. Only five minutes that are over count. */
export function lineEvents(lines: Line[], now: number): HotelEvent[] {
  return lines.flatMap(({ id, day }) => {
    let up: boolean | null = null;
    return day.flatMap(([start, , lost]) => {
      if (lost === null || start! + STEP > now) return [];
      const before = up; up = lost < 50;
      if (before === up || (before === null && up)) return [];
      return [{ id: `line:${id}:${start}`, at: start! + STEP, kind: up ? "line.up" : "line.down", product: "gateway", level: up ? "info" : "critical", title: up ? "An internet line works again" : "An internet line stopped working", detail: up ? undefined : `${Math.round(lost)}% of the checks failed.`, network: id } satisfies HotelEvent];
    });
  });
}

export function registerEvents(app: FastifyInstance, db: PrismaClient, from: EventSources, clock = Date.now) {
  type Range = { gte: Date; lte: Date };
  /** Each source reads on its own. One that fails is named, so a gap is never mistaken for a quiet day. */
  const SOURCES: { name: string; kinds: Kind[]; read: (at: Range, now: number) => Promise<HotelEvent[]> }[] = [
    { name: "Alerts", kinds: ["alert", "alert.cleared"], read: async (at) => (await db.alert.findMany({ where: { OR: [{ openedAt: at }, { clearedAt: at }] }, orderBy: { openedAt: "desc" }, take: MAX })).flatMap((a) => {
      const about = { product: a.kind === "iptv" ? "tv" : a.kind === "security" ? "security" : "system", title: a.title } as const;
      return [{ ...about, id: `alert:${a.id}:${a.reopenCount}`, at: +a.openedAt, kind: "alert" as const, level: a.severity === "critical" ? "critical" as const : "medium" as const, detail: a.detail }, ...(a.clearedAt ? [{ ...about, id: `cleared:${a.id}:${a.reopenCount}`, at: +a.clearedAt, kind: "alert.cleared" as const, level: "info" as const }] : [])];
    }) },
    { name: "Security", kinds: ["threat"], read: async () => {
      const [events, status] = await Promise.all([from.security("/events"), from.security("/status")]);
      const own = new Set(z.object({ networks: z.array(z.looseObject({ id: z.string(), mayOpen: z.boolean() })) }).parse(status).networks.filter((n) => n.mayOpen).map((n) => n.id));
      return z.object({ threats: z.array(threatRow) }).parse(events).threats.map((t) => ({ id: `threat:${t.sid}:${t.device.ip}:${t.last}`, at: t.last, first: t.at, count: t.count, kind: "threat", product: "security", level: SEVERITY[t.severity.toLowerCase()] ?? "medium", title: t.title, network: t.network, outgoing: t.outgoing, guest: !own.has(t.network),
        detail: [t.category, t.blocked ? "Blocked" : "Reported only", own.has(t.network) ? `${t.outgoing ? "To" : "From"} ${t.host ?? t.remote}` : null].filter(Boolean).join(". ") + ".", device: { ip: t.device.ip, mac: t.device.mac?.toLowerCase() } }));
    } },
    { name: "Internet lines", kinds: ["line.down", "line.up"], read: async (_at, now) => lineEvents((await from.lines()).lines, now) },
    { name: "Device manager", kinds: ["device.offline", "device.online", "device.action", "casting.failed"], read: async () => {
      const [list, devices] = await Promise.all([from.deviceEvents(), from.devices()]), known = new Map(devices.map((d) => [d.id, d]));
      return list.flatMap((e): HotelEvent[] => {
        const d = e.deviceId ? known.get(e.deviceId) : undefined, kind = e.type === "action" ? "device.action" : e.type === "test" && e.level !== "info" ? "casting.failed" : e.type !== "status" ? null : e.level === "error" ? "device.offline" : e.message.startsWith("Back online") ? "device.online" : null;
        if (!d || !kind) return [];
        return [{ id: "device:" + e.id, at: Date.parse(e.at), kind, product: d.platform === "chromecast" || d.castBuiltIn ? "casting" : "tv", level: kind === "device.offline" || kind === "casting.failed" ? "medium" : "info", title: `${d.name}: ${e.message}`, room: d.roomNumber, device: { id: d.id, name: d.name, mac: d.mac?.toLowerCase() } }];
      });
    } },
    { name: "Switches and access points", kinds: ["equipment.down", "equipment.up", "equipment.restarted"], read: async () => (await from.equipment()).map((e) => ({ id: "equipment:" + e.id, at: e.at, kind: `equipment.${e.kind}` as const, product: "gateway", level: e.kind === "down" ? "high" : e.kind === "up" ? "info" : "medium",
      title: e.name + (e.kind === "down" ? " stopped answering" : e.kind === "up" ? " is back" : " restarted"), detail: e.minutes ? `It was away for ${e.minutes} ${e.minutes === 1 ? "minute" : "minutes"}.` : undefined, device: { id: e.equipment, name: e.name } })) },
    { name: "Wi-Fi controller", kinds: ["wifi.stranger"], read: async () => (await from.air()).map((e) => ({ id: "air:" + e.id, at: e.at, kind: "wifi.stranger", product: "security", level: "critical",
      title: e.kind === "copy" ? "Someone copies the hotel’s Wi-Fi name" : "An unknown access point is on a hotel cable", detail: [e.name && `“${e.name}”.`, e.near.length && `Heard best at ${e.near[0]}.`].filter(Boolean).join(" ") || undefined })) },
    { name: "New devices", kinds: ["device.unknown"], read: async (at) => (await db.deviceSighting.findMany({ where: { firstSeen: at, baseline: false }, orderBy: { firstSeen: "desc" }, take: MAX })).map((s) => ({ id: "seen:" + s.mac + ":" + +s.firstSeen, at: +s.firstSeen, kind: "device.unknown", product: "security", level: "medium", title: "A device nobody named joined a hotel network", detail: `${s.address}, ${s.mac}`, network: s.network, outgoing: true, device: { mac: s.mac, ip: s.address } })) },
    { name: "Guests", kinds: ["guest.arrived", "guest.left"], read: async (at) => (await db.pmsEvent.findMany({ where: { at, result: "APPLIED", type: { in: ["checkIn", "checkOut"] } }, orderBy: { at: "desc" }, take: MAX })).map((e) => ({ id: "pms:" + e.id, at: +e.at, kind: e.type === "checkIn" ? "guest.arrived" : "guest.left", product: "guests", level: "info", title: e.type === "checkIn" ? "A guest checked in" : "A guest checked out", room: e.room ?? undefined })) },
    { name: "Guest requests", kinds: ["guest.request"], read: async (at) => (await db.roomRequest.findMany({ where: { createdAt: at, source: { not: "automation" } }, include: { room: { select: { roomNumber: true } } }, orderBy: { createdAt: "desc" }, take: MAX })).map((r) => ({ id: "request:" + r.id, at: +r.createdAt, kind: "guest.request", product: "guests", level: "info", title: r.title, room: r.room.roomNumber })) },
    { name: "Room orders", kinds: ["guest.order"], read: async (at) => (await db.roomOrder.findMany({ where: { createdAt: at }, include: { room: { select: { roomNumber: true } } }, orderBy: { createdAt: "desc" }, take: MAX })).map((o) => ({ id: "order:" + o.id, at: +o.createdAt, kind: "guest.order", product: "guests", level: "info", title: `Room order ${o.number}`, room: o.room.roomNumber })) },
    { name: "Staff changes", kinds: ["signin.failed", "change"], read: async (at) => (await db.auditEvent.findMany({ where: { at }, orderBy: { at: "desc" }, take: MAX })).map((a) => {
      const failed = a.route === "/api/auth/login" && [401, 403, 423].includes(a.status);
      return { id: "audit:" + a.id, at: +a.at, kind: failed ? "signin.failed" : "change", product: "system", level: failed ? "low" : "info", title: failed ? "A console sign-in failed" : `${a.method} ${a.route}`, ...(failed ? {} : { change: { user: a.username, method: a.method, route: a.route, target: a.target, status: a.status } }) };
    }) },
  ];

  /** Oldest first. */
  async function read(q: { from: number; to: number; kinds?: readonly Kind[] }) {
    const at = { gte: new Date(q.from), lte: new Date(q.to) }, wanted = SOURCES.filter((s) => !q.kinds || s.kinds.some((k) => q.kinds!.includes(k))), now = clock();
    const parts = await Promise.allSettled(wanted.map((s) => s.read(at, now)));
    const missing = parts.flatMap((p, i) => { if (p.status === "fulfilled") return []; app.log.debug({ error: p.reason, source: wanted[i].name }, "an event source did not answer"); return [wanted[i].name]; });
    const events = parts.flatMap((p) => (p.status === "fulfilled" ? p.value : [])).filter((e) => e.at >= q.from && e.at <= q.to && (!q.kinds || q.kinds.includes(e.kind))).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    // A source that gave all it may could have had more.
    return { events, missing, cut: parts.some((p) => p.status === "fulfilled" && p.value.length >= MAX) };
  }

  /** Notices devices nobody named on the hotel's own networks. The first look only learns what is there. */
  async function look() {
    const [plan, heard, managed] = await Promise.all([from.gateway().then((v) => planShape.parse(v).config as unknown as Plan), from.gateway("/tables").then((v) => neighbours.parse(v).neighbours), from.devices()]);
    const now = new Date(clock()), baseline = !(await db.siteConfig.findUnique({ where: { id: "sightings" } })), found = new Map((await strangers(db, plan, heard, managed)).map((n) => [n.mac.toLowerCase(), n]));
    for (const [mac, n] of [...found].slice(0, MAX)) await db.deviceSighting.upsert({ where: { mac }, create: { mac, network: n.port, address: n.address, firstSeen: now, lastSeen: now, baseline }, update: { network: n.port, address: n.address, lastSeen: now } });
    if (baseline) await db.siteConfig.upsert({ where: { id: "sightings" }, create: { id: "sightings", payload: { since: +now } }, update: {} });
    await db.deviceSighting.deleteMany({ where: { lastSeen: { lt: new Date(+now - 90 * DAY) } } });
  }

  const query = z.object({ from: z.coerce.number().int().min(0), to: z.coerce.number().int().min(0) }).refine((q) => q.from < q.to && q.to - q.from <= 31 * DAY, "Choose a time of at most 31 days");
  app.get("/api/ops/timeline", { preHandler: requirePermission("system.view") }, async (req, reply) => {
    const q = query.safeParse(req.query);
    if (!q.success) return reply.badRequest(zodMessage(q.error));
    const mine = permissionsFor(req.account!.role), kinds = KIND_IDS.filter((k) => mine.includes(KINDS[k])), { events, missing, cut } = await read({ ...q.data, kinds });
    // What a guest's device is, and where it goes, stays between the guest and the gateway.
    return reply.header("Cache-Control", "no-store").send({ kinds, missing, cut: cut || events.length > 2000, events: events.reverse().slice(0, 2000).map(({ id, guest, device, first: _first, ...e }) => ({ id: guest ? "threat:" + e.at + ":" + e.title : id, ...e, ...(guest || !device ? { guest } : { device }) })) });
  });

  let timer: NodeJS.Timeout | undefined, busy: Promise<void> | null = null;
  app.addHook("onClose", async () => { clearInterval(timer); await busy; });
  return { read, look, start: () => { timer = setInterval(() => { busy ??= look().catch((error) => app.log.debug({ error }, "new devices could not be checked")).finally(() => { busy = null; }); }, 60_000); timer.unref(); } };
}
export type Events = ReturnType<typeof registerEvents>;
