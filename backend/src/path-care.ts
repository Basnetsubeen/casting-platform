import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { Refused, type Past, type ReviewItem, type ReviewSource } from "./review.js";
import { zodMessage } from "./zod-message.js";

const ID = "path-care", MIN = 60_000, EVERY = 5 * MIN, TRIES = 3, AGAIN = 30 * 86_400_000;
export interface GatewayVlan { vlan: number; name: string; guest: boolean }
/** Mirrors `Missing` in device-manager/src/equipment.ts. */
export interface PathMissing { id: string; kind: "uplink" | "link" | "point" | "nowhere"; equipment: string; name: string; port: string; label: string; vlan: number; network: string; guest: boolean; others: number; point?: string; able: boolean; allowed: boolean }
export interface Paths { found: PathMissing[]; networks: (GatewayVlan & { switches: number; points: number })[]; read: number; unread: string[]; points: number }
type Case = PathMissing & { at: number; seen: number; state: "found" | "added"; tries: number; why?: string; /** It was added before, and the switch forgot it. */ again?: boolean; settled?: { by: string; at: number; note: string } };
interface Kept { on: boolean; cases: Case[]; past: Past[]; /** When each was last added. */ done: Record<string, number> }
export interface PathHands {
  /** Null when the gateway or the switches can't be read. */
  read: () => Promise<Paths | null>;
  /** Throws, with words for staff, when it may not or can't. */
  add: (id: string, careful: boolean) => Promise<unknown>;
  drop: (id: string) => Promise<unknown>;
}
type Port = { portId?: string; role: string; interfaceName: string; subnet?: string; tags?: { id: number; name?: string; service?: string; subnet: string; off?: boolean }[] };
/** Every network this device sends to the switches with a number of its own. Networks for containers (port8) stay inside it. */
export const gatewayVlans = (ports: Port[]): GatewayVlan[] => ports.filter((p) => p.portId !== "port8").flatMap((p) => (p.tags ?? []).filter((t) => !t.off).map((t) => ({ vlan: t.id, name: t.name || "VLAN " + t.id, guest: t.service === "GUEST" })));

const place = (c: PathMissing) => c.point ?? `${c.name}, socket ${c.port}${c.label ? ` (${c.label})` : ""}`, many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const WHY = {
  uplink: (c) => `${many(c.others, "socket")} on ${c.name} ${c.others === 1 ? "uses" : "use"} this network, but the socket that leads to this device doesn’t carry it. Devices there get no address.`,
  link: (c) => `Another switch uses this network behind socket ${c.port} of ${c.name}, but that socket doesn’t carry it. Devices there get no address.`,
  point: (c) => `${many(c.others, "other access point")} ${c.others === 1 ? "has" : "have"} this network on their socket. Phones that join it here get no address.`,
  nowhere: (c) => `This device sends it to ${c.name}, but no switch passes it on, so nothing can use it yet.`,
} satisfies Record<PathMissing["kind"], (c: PathMissing) => string>;

/**
 * A network that works in one corridor and not in the next is nearly always missing on one switch socket. This compares
 * the gateway's networks with what every socket on the way carries, and can add the missing one.
 */
export function registerPathCare(app: FastifyInstance, db: PrismaClient, hands: PathHands, now: () => number = Date.now) {
  const load = async (): Promise<Kept> => ({ on: false, cases: [], past: [], done: {}, ...((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as Partial<Kept> | undefined) });
  const save = async (k: Kept) => { const payload = JSON.parse(JSON.stringify({ ...k, past: k.past.slice(0, 50) })); await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } }); };
  let queue: Promise<unknown> = Promise.resolve(), last: { at: number; paths: Paths } | null = null;
  const serial = <T,>(work: () => Promise<T>): Promise<T> => { const run = queue.then(work); queue = run.catch(() => undefined); return run; };
  const log = (k: Kept, c: Case, decision: string, by = "Aurora", note = "") => k.past.unshift({ id: `${c.id}/${now()}/${k.past.length}`, at: now(), by, product: "gateway", title: `${c.network} missing at ${place(c)}`, decision, note, ...(by === "Aurora" && decision === "Network added" && { fixed: true as const }) });
  const add = async (k: Kept, c: Case, careful: boolean, by?: string, note?: string) => { await hands.add(c.id, careful); Object.assign(c, { state: "added", at: now(), why: undefined, settled: undefined, again: !!k.done[c.id] }); k.done[c.id] = now(); log(k, c, "Network added", by, note); };

  const read = async () => { const paths = await hands.read().catch(() => null); if (paths) last = { at: now(), paths }; return paths; };

  const round = () => serial(async () => {
    const paths = await read();
    // Not knowing is no reason to act, and no reason to call it over.
    if (!paths) return;
    const k = await load(), before = JSON.stringify(k), here = new Map(paths.found.map((f) => [f.id, f]));
    for (const [id, at] of Object.entries(k.done)) if (now() - at > AGAIN) delete k.done[id];
    for (const c of [...k.cases]) {
      const f = here.get(c.id);
      if (c.state === "added") { if (f) Object.assign(c, f, { state: "found", seen: 1 }); continue; }
      if (f) { Object.assign(c, f, { seen: c.seen + 1 }); continue; }
      // A switch that can't be read says nothing about its own sockets.
      if (paths.unread.includes(c.name)) continue;
      if (c.seen > 1) log(k, c, "Gone by itself");
      k.cases = k.cases.filter((x) => x !== c);
    }
    for (const f of here.values()) if (!k.cases.some((c) => c.id === f.id)) k.cases.push({ ...f, at: now(), seen: 1, state: "found", tries: 0 });
    for (const c of k.cases) {
      if (!k.on || c.state !== "found" || c.seen < 2 || c.settled || !c.guest || !c.able || !c.allowed || c.tries >= TRIES) continue;
      c.tries++;
      try { await add(k, c, true); } catch (error) { c.why = (error as Error).message; }
    }
    if (JSON.stringify(k) !== before) await save(k);
    if (k.cases.some((c) => c.state === "added" && c.at >= last!.at)) await read();
  });
  const set = (on: boolean) => serial(async () => { const k = await load(); await save({ ...k, on, cases: k.cases.map((c) => ({ ...c, tries: 0 })) }); });

  const may = { preHandler: requirePermission("network.manage") }, root = "/api/ops/path-care";
  app.get(root, may, async (_req, reply) => {
    const k = await load();
    return reply.header("Cache-Control", "no-store").send({ on: k.on, at: last?.at ?? null, read: last?.paths.read ?? null, unread: last?.paths.unread ?? [], points: last?.paths.points ?? 0,
      networks: (last?.paths.networks ?? []).map((n) => ({ ...n, missing: last!.paths.found.filter((f) => f.vlan === n.vlan).map((f) => ({ kind: f.kind, where: place(f), equipment: f.equipment })) })), added: k.cases.filter((c) => c.state === "added").length, waiting: k.cases.filter((c) => c.state === "found" && c.seen > 1 && !c.settled).length });
  });
  app.put(root, may, async (req, reply) => {
    const b = z.strictObject({ on: z.boolean() }).safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    await set(b.data.on);
    return { on: b.data.on };
  });

  const item = (c: Case): ReviewItem => {
    const base = { id: c.id, product: "gateway" as const, at: c.at, level: "warning" as const, facts: [{ label: "Network", value: `${c.network}, VLAN ${c.vlan}` }, { label: "Switch", value: c.name }, { label: "Socket", value: c.port + (c.label ? ` (${c.label})` : "") }], ...(c.settled ? { settled: c.settled } : {}) };
    if (c.state === "added") return { ...base, title: `${c.network} was added at ${place(c)}`, detail: `It was missing there.${c.again ? ` It was added before and is gone again, so ${c.name} probably restarted without keeping it.` : ""} Save the settings on the switch, or it forgets this when it restarts.`,
      choices: [{ id: "keep", label: "Keep it", does: "It leaves this list." }, { id: "undo", label: "Take it away", does: "The socket is as it was before, and it isn’t added again." }], alert: "A network was added to a switch socket and waits for review" };
    const how = c.why ?? (c.kind === "nowhere" ? "Create it on the switch, and add it to the sockets that need it." : !c.able ? `Create VLAN ${c.vlan} on ${c.name} first.` : !c.allowed ? `It can be added from here. Allow it under Network, Switches and access points, ${c.name}, Change.` : "");
    return { ...base, title: c.kind === "nowhere" ? `No switch carries ${c.network}` : `${c.network} is missing at ${place(c)}`, detail: `${WHY[c.kind](c)} ${how}`.trim(),
      choices: [...(c.able && c.allowed ? [{ id: "add", label: "Add it", does: `Only socket ${c.port} on ${c.name} changes. Its other networks stay.`, ...(!c.guest && { danger: true }) }] : []), ...(c.settled ? [] : [{ id: "leave", label: "Leave it", does: "It is meant to be this way, or someone is on it." }])], alert: "A network is missing on a switch socket" };
  };
  const review: ReviewSource = {
    id: "paths", name: "Networks on switches", needs: "network.manage", kind: "service",
    async list() { const k = await load(); return { past: k.past, items: k.cases.filter((c) => c.state === "added" || c.seen > 1).map(item) }; },
    decide: (id, choice, who, note) => serial(async () => {
      const k = await load(), c = k.cases.find((x) => x.id === id);
      if (!c) throw new Refused(409, "This is already settled. Reload the page.");
      if (!item(c).choices.some((x) => x.id === choice)) throw new Refused(400, "Choose one of the answers shown.");
      const work = <T,>(p: Promise<T>) => p.catch((e: Error) => { throw new Refused(409, e.message || "It did not work. Try again."); }), settled = { by: who.name, at: now(), note };
      if (choice === "add") await work(add(k, c, false, who.name, note));
      else if (choice === "keep") { log(k, c, "Kept", who.name, note); k.cases = k.cases.filter((x) => x !== c); }
      else if (choice === "undo") { await work(hands.drop(c.id)); Object.assign(c, { state: "found", seen: 2, settled }); delete k.done[c.id]; log(k, c, "Taken away again", who.name, note); }
      else { c.settled = settled; log(k, c, "Left as it is", who.name, note); }
      await save(k);
      if (choice === "add" || choice === "undo") await read();
    }),
  };
  return { round, set, review, start() { const timer = setInterval(() => void round().catch((error: unknown) => app.log.warn({ error }, "The networks on switches could not be compared")), EVERY); timer.unref(); setTimeout(() => void round().catch(() => undefined), 90_000).unref(); return timer; } };
}
