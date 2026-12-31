import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { zodMessage } from "./zod-message.js";

const ID = "room-ready", MIN = 60_000, DAY = 24 * 60 * MIN;
/** The TV needs a moment after a guest leaves, a repair about ten minutes. Then staff are told. */
const SETTLE = 5 * MIN, ENOUGH = 30 * MIN, AT_ONCE = 3, TRIES = 3;
/** iPads check in every few seconds. */
const QUIET = 10 * MIN;
export interface RoomDevice { id: string; name: string; /** "cast" is anything that casts, also a TV with it built in. */ kind: "cast" | "tv"; status: string; seen?: number | null; playing: boolean; /** Can be put to sleep from here, and wasn't seen on. */ standby: boolean; test: { at: number; ok: boolean } | null }
export interface RoomFacts {
  room: string; occupied: boolean; /** When the last guest left. Null when nobody saw it. */ left: number | null;
  casting: number; /** Wi-Fi codes that still work. */ codes: number; /** When its iPad was last heard. Null without one. */ tablet: number | null;
  requests: string[]; orders: number; /** Devices that seem to be plugged into another room. */ wrong: string[]; devices: RoomDevice[];
}
/** `ok` is null when it isn't known. `mending` has its own repair, which tells staff itself. */
export type Step = { id: "guest" | "screen" | "cast" | "tv" | "ipad" | "place" | "jobs"; ok: boolean | null; say: string; mending?: true };
export type ReadyState = "ready" | "not-ready" | "unchecked" | "guest" | "nothing";
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What the next guest would find. Nothing counts as fine because it is not known. */
export function readiness(f: RoomFacts, now: number): { state: ReadyState; say: string; steps: Step[] } {
  if (f.occupied) return { state: "guest", say: "A guest has this room", steps: [] };
  if (!f.devices.length && f.tablet === null && !f.casting && !f.codes && !f.requests.length && !f.orders) return { state: "nothing", say: "No devices in this room", steps: [] };
  const steps: Step[] = [], add = (id: Step["id"], ok: boolean | null, say: string, more: object = {}) => steps.push({ id, ok, say, ...more }), since = Math.max(f.left ?? 0, now - DAY);
  // Nobody was seen to leave, so whoever is signed in may well be in the room: a meeting, or a hotel that doesn't check guests in here.
  const wrong = f.left === null ? null : false;
  add("guest", f.casting || f.codes ? wrong : true, !f.casting && !f.codes ? "Nobody is signed in" : wrong === null ? "A phone is signed in, but no guest is checked in" : "The last guest’s phone is still signed in");
  if (f.devices.length) { const on = f.devices.find((d) => d.playing); add("screen", on ? wrong : true, on ? `Something still plays on the ${on.name}` : "Nothing is playing"); }
  const casts = f.devices.filter((d) => d.kind === "cast");
  if (casts.length) {
    const ill = casts.find((d) => d.status === "degraded"), gone = casts.find((d) => d.status === "offline" && d.seen != null && now - d.seen > DAY), bad = casts.find((d) => d.test && d.test.at >= since && !d.test.ok), old = casts.find((d) => !d.test || d.test.at < since);
    if (ill) add("cast", false, `The ${ill.name} has a problem`);
    else if (gone) add("cast", false, `The ${gone.name} hasn’t answered for ${many(Math.floor((now - gone.seen!) / DAY), "day")}`);
    else if (bad) add("cast", false, "The casting test failed", { mending: true });
    else if (old) add("cast", null, old.status === "online" ? "Casting wasn’t tested since the last guest" : `The ${old.name} is off, so casting can’t be tested`);
    else add("cast", true, "Casting was tested since the last guest");
  }
  // A TV that is off is normal.
  const tv = f.devices.filter((d) => d.kind === "tv"), sick = tv.find((d) => d.status === "degraded");
  if (tv.length) add("tv", !sick, sick ? `The ${sick.name} has a problem` : "No problem found on the TV");
  if (f.tablet !== null) { const ok = now - f.tablet <= QUIET; add("ipad", ok, ok ? "The iPad is online" : "The iPad is offline"); }
  if (f.wrong.length) add("place", false, `${f.wrong.join(" and ")} ${f.wrong.length === 1 ? "seems" : "seem"} to be plugged into another room`);
  const jobs = [...(f.requests.length ? [`${many(f.requests.length, "open request")}: ${f.requests.slice(0, 3).join(", ")}`] : []), ...(f.orders ? [many(f.orders, "order") + " on the way"] : [])];
  add("jobs", !jobs.length, jobs.join(". ") || "No open jobs", jobs.length ? { mending: true } : {});
  const bad = steps.filter((s) => s.ok === false), unknown = steps.filter((s) => s.ok === null), first = bad[0] ?? unknown[0], more = (bad.length || unknown.length) - 1;
  return { state: bad.length ? "not-ready" : unknown.length ? "unchecked" : "ready", say: first ? first.say + (more > 0 ? `, and ${more} more` : "") : "Ready", steps };
}

type Left = { at: number; cleared: number; tested: string[]; told?: true };
interface Kept { on: boolean; /** Rooms with a guest at the last look. Null before the first. */ guests: string[] | null; left: Record<string, Left> }
export interface ReadyHands {
  facts: () => Promise<RoomFacts[]>;
  /** Signs the last guest out of the room and closes what plays there. */
  clear: (room: string) => Promise<unknown>;
  test: (id: string) => Promise<unknown>;
  /** Puts the room's TVs to sleep again after a test switched them on. */
  off: (room: string) => Promise<unknown>;
  ask: (room: string, title: string) => Promise<unknown>;
}

/** Gets a room ready for the next guest as soon as the last one has left, and says what it could not do. */
export function registerRoomReady(app: FastifyInstance, db: PrismaClient, hands: ReadyHands, now: () => number = Date.now) {
  const load = async (): Promise<Kept> => ({ on: false, guests: null, left: {}, ...((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as Partial<Kept> | undefined) });
  const save = async (k: Kept) => { const payload = JSON.parse(JSON.stringify(k)); await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } }); };
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T,>(work: () => Promise<T>): Promise<T> => { const run = queue.then(work); queue = run.catch(() => undefined); return run; };
  const attempt = (what: string, work: Promise<unknown>) => work.catch((error: unknown) => app.log.warn({ error }, what));

  const round = () => serial(async () => {
    const k = await load(), before = JSON.stringify(k), all = await hands.facts(), t = now(), had = new Set(k.guests ?? []);
    for (const f of all) {
      if (f.occupied) delete k.left[f.room];
      else if (had.has(f.room)) k.left[f.room] = { at: t, cleared: 0, tested: [] };
    }
    k.guests = all.filter((f) => f.occupied).map((f) => f.room);
    const here = new Map(all.map((f) => [f.room, f]));
    for (const room of Object.keys(k.left)) if (!here.has(room)) delete k.left[room];
    // When a guest left is written down before anything else, so a stop in between doesn't lose it.
    if (JSON.stringify(k) !== before) await save(k);
    if (!k.on) return;
    let tests = 0, changed = false;
    await Promise.all(Object.entries(k.left).map(async ([room, l]) => {
      const f = { ...here.get(room)!, left: l.at }, bad = readiness(f, t).steps.filter((s) => s.ok === false);
      if (bad.some((s) => s.id === "guest" || s.id === "screen") && l.cleared < TRIES) { l.cleared++; changed = true; await attempt("A room could not be cleared", hands.clear(room)); }
      if (t - l.at >= SETTLE) {
        const due = f.devices.filter((d) => d.kind === "cast" && d.status === "online" && !l.tested.includes(d.id) && !(d.test && d.test.at >= l.at)).slice(0, AT_ONCE - tests);
        tests += due.length;
        for (const d of due) { const slept = f.devices.some((x) => x.standby); l.tested.push(d.id); changed = true; await attempt("Casting could not be tested in an empty room", hands.test(d.id)); if (slept) await attempt("A TV could not be put to sleep after a test", hands.off(room)); }
      }
      const tell = bad.filter((s) => !s.mending);
      if (t - l.at >= ENOUGH && !l.told && tell.length) { l.told = true; changed = true; await attempt("Staff could not be asked about a room", hands.ask(room, "Before the next guest: " + tell.map((s) => s.say).join(". "))); }
    }));
    if (changed) await save(k);
  });
  const set = (on: boolean) => serial(async () => save({ ...(await load()), on }));
  async function view() {
    const [k, all] = await Promise.all([load(), hands.facts()]), t = now();
    return { on: k.on, rooms: all.map((f) => { const left = k.left[f.room]?.at ?? null; return { room: f.room, left, ...readiness({ ...f, left }, t), tests: f.occupied ? [] : f.devices.filter((d) => d.kind === "cast" && d.status === "online").map((d) => d.id) }; }) };
  }

  app.get("/api/ops/room-ready", { preHandler: requirePermission("devices.view") }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    try { return await view(); } catch (error) { req.log.warn({ error }, "rooms could not be checked"); return reply.badGateway("The rooms can’t be checked right now."); }
  });
  app.put("/api/ops/room-ready", { preHandler: requirePermission("devices.manage") }, async (req, reply) => {
    const b = z.strictObject({ on: z.boolean() }).safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    await set(b.data.on);
    return b.data;
  });
  /** Rooms it looked after because a guest left between two moments. */
  const reset = async (from: number, to: number) => { const k = await load(); return k.on ? Object.values(k.left).filter((l) => l.at >= from && l.at < to).length : null; };
  return { round, set, view, reset, facts: hands.facts, start() { const timer = setInterval(() => void round().catch((error: unknown) => app.log.warn({ error }, "Rooms could not be got ready")), MIN); timer.unref(); return timer; } };
}
