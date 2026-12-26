import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { Refused, type Past, type ReviewItem, type ReviewSource } from "./review.js";
import { zodMessage } from "./zod-message.js";

const ID = "router-care", MIN = 60_000, TRIES = 6;
/** A search may have heard it just before its socket went off. Later than this, it is plugged in somewhere else. */
const SETTLE = 10 * MIN;
type Found = { network: string; name: string; mac: string; address: string; guest: boolean; own: boolean; first: number; last: number };
export type Servers = { at: number; searched: string[]; found: Found[] };
type Socket = { name: string; port: string; label: string };
type Case = Pick<Found, "network" | "name" | "mac" | "address" | "guest" | "own"> & { id: string; at: number; state: "found" | "closed"; where?: Socket; tries: number; search: number; why?: string; settled?: { by: string; at: number; note: string } };
interface Kept { on: boolean; trusted: string[]; cases: Case[]; past: Past[] }
export interface RouterHands {
  /** Who else hands out addresses. Null when that isn't known. */
  servers: () => Promise<Servers | null>;
  where: (mac: string) => Promise<Socket | null>;
  /** Switches off the socket it is plugged into. Throws, with words for staff, when it may not or can't. */
  close: (mac: string, careful: boolean) => Promise<Socket>;
  reopen: (mac: string) => Promise<unknown>;
  closed: () => Promise<{ mac: string }[]>;
}
const spot = (s: Socket) => `${s.name}, ${s.port}${s.label ? ` (${s.label})` : ""}`;

/**
 * A guest's own router, plugged in the wrong way round, hands out addresses that lead nowhere and takes the internet away
 * from every room behind the same switch. This switches off the one socket it is plugged into, and waits for a person.
 */
const OFF = "Socket switched off";
export function registerRouterCare(app: FastifyInstance, db: PrismaClient, hands: RouterHands, now: () => number = Date.now) {
  const load = async (): Promise<Kept> => ({ on: false, trusted: [], cases: [], past: [], ...((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as Partial<Kept> | undefined) });
  const save = async (k: Kept) => { const payload = JSON.parse(JSON.stringify({ ...k, past: k.past.slice(0, 50) })); await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } }); };
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T,>(work: () => Promise<T>): Promise<T> => { const run = queue.then(work); queue = run.catch(() => undefined); return run; };
  const log = (k: Kept, c: Case, decision: string, by = "Aurora", note = "") => k.past.unshift({ id: `${c.id}/${now()}/${k.past.length}`, at: now(), by, product: "gateway", title: c.own ? `Loop on ${c.name}` : `Second address server on ${c.name}`, decision, note, ...(by === "Aurora" && decision === OFF && { fixed: true as const }) });
  const closed = (k: Kept, c: Case, where: Socket, by?: string, note?: string) => { Object.assign(c, { state: "closed", where, at: now(), why: undefined, settled: undefined }); log(k, c, OFF, by, note); };

  const round = () => serial(async () => {
    const s = await hands.servers();
    // Not knowing is no reason to act, and no reason to call it over.
    if (!s) return;
    const k = await load(), before = JSON.stringify(k), key = (f: Found) => (f.own ? `loop/${f.network}` : `${f.network}/${f.mac}`), here = new Map(s.found.map((f) => [key(f), f]));
    const off = k.cases.some((c) => c.state === "closed") ? new Set((await hands.closed()).map((c) => c.mac.toLowerCase())) : null;
    for (const c of [...k.cases]) {
      const f = here.get(c.id), done = (decision: string) => { log(k, c, decision); k.cases = k.cases.filter((x) => x !== c); };
      if (c.state === "found" && !f && s.searched.includes(c.network)) done("Gone by itself");
      else if (c.state === "closed" && !off!.has(c.mac)) done("Socket is on again");
      else if (c.state === "closed" && f && f.last > c.at + SETTLE) Object.assign(c, { state: "found", tries: 0, settled: undefined, why: "Its socket is off, but it still answers. It was probably moved." });
    }
    for (const [id, f] of here) {
      if (k.trusted.includes(f.mac)) continue;
      let c = k.cases.find((x) => x.id === id);
      if (!c) k.cases.push((c = { id, network: f.network, name: f.name, mac: f.mac, address: f.address, guest: f.guest, own: f.own, at: now(), state: "found", tries: 0, search: 0 }));
      if (c.state !== "found" || c.own) continue;
      c.where = (await hands.where(c.mac).catch(() => null)) ?? c.where;
      // On the hotel's own networks it may well be the hotel's own server, so only a person decides there.
      if (!k.on || !c.guest || c.settled || c.search === s.at || c.tries >= TRIES) continue;
      Object.assign(c, { search: s.at, tries: c.tries + 1 });
      try { closed(k, c, await hands.close(c.mac, true)); } catch (error) { c.why = (error as Error).message; }
    }
    if (JSON.stringify(k) !== before) await save(k);
  });
  const set = (on: boolean) => serial(async () => { const k = await load(); await save({ ...k, on, cases: k.cases.map((c) => ({ ...c, tries: 0 })) }); });

  const may = { preHandler: requirePermission("network.manage") }, root = "/api/ops/router-care";
  app.get(root, may, async (_req, reply) => {
    const [k, s] = await Promise.all([load(), hands.servers().catch(() => null)]);
    return reply.header("Cache-Control", "no-store").send({ on: k.on, searched: s && { at: s.at, networks: s.searched.length }, cases: k.cases.map(({ name, state, own, at }) => ({ name, state, own, at })), trusted: k.trusted.length });
  });
  app.put(root, may, async (req, reply) => {
    const b = z.strictObject({ on: z.boolean(), /** Forgets which devices belong to the hotel. */ forget: z.literal(true).optional() }).safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    await set(b.data.on);
    if (b.data.forget) await serial(async () => save({ ...(await load()), trusted: [] }));
    return { on: b.data.on };
  });

  const item = (c: Case): ReviewItem => {
    const facts = [...(c.own ? [] : [{ label: "Hardware address", value: c.mac }, { label: "Its own address", value: c.address }, { label: "Plugged into", value: c.where ? spot(c.where) : "Not known. No switch on your list has heard from it." }]), { label: "Network", value: c.name }];
    const base = { id: c.id, product: "gateway" as const, at: c.at, facts, ...(c.settled ? { settled: c.settled } : {}) };
    if (c.state === "closed") return { ...base, level: "warning", title: `A socket is switched off: ${spot(c.where!)}`, detail: "A router plugged in there handed out addresses, which takes the internet away from others on the same network. Ask the guest to unplug it, or to use its Internet socket instead.",
      choices: [{ id: "open", label: "Switch the socket on", does: "Do this once the router is gone. If it still hands out addresses, the socket goes off again." }, ...(c.settled ? [] : [{ id: "keep", label: "Leave it off", does: "It leaves this list. The socket stays off." }])], alert: "A socket was switched off and waits for review" };
    const leave = c.settled ? [] : [{ id: "leave", label: "Someone is on it", does: "It leaves this list. It is reported as over when nothing is found any more." }];
    if (c.own) return { ...base, level: "critical", title: `A cable makes a loop on ${c.name}`, detail: "What this device sends comes back to it. A cable connects this network to itself or to another hotel network, and that can stop everything on it. Look for a cable with both ends in the same switch, or one plugged in recently.",
      choices: leave, alert: "A cable makes a loop in the network" };
    return { ...base, level: "critical", title: `Another device hands out addresses on ${c.name}`, detail: c.why ?? "Phones and TVs that take an address from it can lose the internet. It is usually a guest’s own router, plugged in the wrong way round.",
      choices: [...(c.where ? [{ id: "close", label: "Switch off its socket", does: `Only ${spot(c.where)} loses its link.` }] : []), { id: "trust", label: "It belongs to the hotel", does: "It is never reported or switched off again.", danger: true }, ...leave], alert: "Another device hands out addresses" };
  };
  const review: ReviewSource = {
    id: "router", name: "Address servers", needs: "network.manage", kind: "service",
    async list() { const k = await load(); return { past: k.past, items: k.cases.map(item) }; },
    decide: (id, choice, who, note) => serial(async () => {
      const k = await load(), c = k.cases.find((x) => x.id === id), end = () => { k.cases = k.cases.filter((x) => x !== c); };
      if (!c) throw new Refused(409, "This is already settled. Reload the page.");
      if (!item(c).choices.some((x) => x.id === choice)) throw new Refused(400, "Choose one of the answers shown.");
      const work = <T,>(p: Promise<T>) => p.catch((e: Error) => { throw new Refused(409, e.message || "It did not work. Try again."); });
      if (choice === "close") closed(k, c, await work(hands.close(c.mac, false)), who.name, note);
      else if (choice === "open") { await work(hands.reopen(c.mac)); log(k, c, "Socket on again", who.name, note); end(); }
      else if (choice === "trust") { k.trusted.push(c.mac); log(k, c, "Belongs to the hotel", who.name, note); end(); }
      else { c.settled = { by: who.name, at: now(), note }; log(k, c, choice === "keep" ? "Left off" : "Someone is on it", who.name, note); }
      await save(k);
    }),
  };
  return { round, set, review, start() { const timer = setInterval(() => void round().catch((error: unknown) => app.log.warn({ error }, "Second address servers could not be looked after")), MIN); timer.unref(); return timer; } };
}
