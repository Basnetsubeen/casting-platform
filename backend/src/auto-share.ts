import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import type { Past, ReviewSource } from "./review.js";
import { zodMessage } from "./zod-message.js";

const ID = "auto-share", MIN = 60_000, STEP = 5 * MIN;
/** A guest is never slowed to less than this share of the plan. */
const LEAST = 25;
/** Without a fresh reading for this long, every guest gets the full speed back. */
const STALE = 15 * MIN;

/** One internet line, as network-config-service keeps it: [start, delay in ms, loss in %, bytes in, bytes out]. */
export interface LineDay { id: string; day: [number, number | null, number | null, number, number][]; tests: { at: number; down: number | null; up: number | null }[] }
export type LineState = "full" | "slow" | "steady" | "easy" | "unknown";
export interface Judged { id: string; state: LineState; /** Share of the measured speed in use, in %. */ use: number | null; delay: number | null; usual: number | null }
const middle = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];

/** How a line did in the last five complete minutes. */
export function judge(line: LineDay, now: number): Judged {
  const at = Math.floor(now / STEP) * STEP - STEP, b = line.day.find((x) => x[0] === at);
  const delays = line.day.flatMap((x) => (x[0] < at && x[1] !== null ? [x[1]] : [])).sort((x, y) => x - y), usual = delays.length >= 12 ? delays[Math.floor(delays.length / 5)] : null;
  const none: Judged = { id: line.id, state: "unknown", use: null, delay: b?.[1] ?? null, usual };
  // A speed test fills the line on purpose.
  if (!b || line.tests.some((t) => t.at > at - MIN && t.at < at + STEP)) return none;
  const speed = (k: "down" | "up") => { const v = line.tests.flatMap((t) => (t[k] ? [t[k]!] : [])).slice(-5); return v.length ? middle(v) : null; };
  const part = (bytes: number, mbps: number | null) => (mbps ? (bytes * 8) / (STEP / 1000) / 1e6 / mbps : null);
  const parts = [part(b[3], speed("down")), part(b[4], speed("up"))].filter((v) => v !== null), use = parts.length ? Math.max(...parts) : null;
  const late = b[1] !== null && usual !== null && b[1] >= Math.max(usual * 2.5, usual + 40);
  if (use === null && (b[1] === null || usual === null)) return none;
  // A slow line that carries little has another fault, and slowing guests would not mend it.
  const loaded = use !== null ? use >= 0.5 : b[3] + b[4] >= 0.6 * Math.max(...line.day.map((x) => x[3] + x[4]));
  const state = use !== null && use >= 0.85 ? "full" : late ? (loaded ? "slow" : "steady") : use === null || use < 0.65 ? "easy" : "steady";
  return { id: line.id, state, use: use === null ? null : Math.round(use * 100), delay: b[1], usual };
}

interface Spell { from: number; line: string; why: "full" | "slow"; low: number; worst: number | null }
interface Kept { on: boolean; floorKbps: number; keep: string[]; share: number; /** When the lines were last read. */ at: number; /** The five minutes last acted on. */ seen: number; easy: number; spell: Spell | null; past: Past[]; lines: (Judged & { name: string })[] }
export interface AutoShare { share: number; floorKbps: number; keep: string[] }
const settings = z.strictObject({ on: z.boolean(), floorKbps: z.number().int().min(1000).max(100_000), keep: z.array(z.string().max(64)).max(50) });
/** Only this ending counts as put right. */
const EASED = "then back to normal";
export interface ShareHands { lines: () => Promise<LineDay[]>; name: (id: string) => Promise<string>; /** Guest speeds changed. */ changed: () => void }

/** The share in force. Null when everyone has their full speed. */
export async function readAutoShare(db: PrismaClient, now: number): Promise<AutoShare | null> {
  const k = (await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as Partial<Kept> | undefined;
  return k?.on && k.share! < 100 && now - k.at! < STALE ? { share: k.share!, floorKbps: k.floorKbps!, keep: k.keep! } : null;
}

/** Lowers guests' top speeds while an internet line is full or slow, and gives them back after. Calls and pages use little, so only the heavy use shrinks. */
export function registerAutoShare(app: FastifyInstance, db: PrismaClient, hands: ShareHands, now: () => number = Date.now) {
  const load = async (): Promise<Kept> => ({ on: false, floorKbps: 5000, keep: [], share: 100, at: 0, seen: 0, easy: 0, spell: null, past: [], lines: [], ...((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as Partial<Kept> | undefined) });
  const save = async (k: Kept) => { const payload = JSON.parse(JSON.stringify({ ...k, past: k.past.slice(0, 50) })); await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } }); };
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T,>(work: () => Promise<T>): Promise<T> => { const run = queue.then(work); queue = run.catch(() => undefined); return run; };
  /** Ends a busy spell and writes down what it did. */
  const end = (k: Kept, after: number | null, back: string) => {
    const s = k.spell;
    if (s) k.past.unshift({ id: `${ID}/${s.from}`, at: now(), by: "Aurora", product: "gateway", ...(back === EASED && { fixed: true as const }), title: `${s.line} was ${s.why}`, decision: `Guest speeds went down to ${s.low}%, ${back}`,
      note: s.worst === null ? "" : `Answers took up to ${Math.round(s.worst)} ms${after === null ? "" : `, and ${Math.round(after)} ms after`}.` });
    Object.assign(k, { share: 100, spell: null, easy: 0 });
  };

  const round = () => serial(async () => {
    const k = await load(), step = Math.floor(now() / STEP), before = k.share;
    if (k.seen === step) return;
    const lines = await hands.lines().then((l) => Promise.all(l.map(async (x) => ({ ...judge(x, now()), name: await hands.name(x.id).catch(() => "Internet line " + x.id.replace("port", "")) }))), () => []);
    // The five minutes just over may not be written yet, so it looks again a minute later.
    if (!lines.some((l) => l.state !== "unknown")) {
      if (k.share < 100 && now() - k.at >= STALE) { end(k, null, "then back because the line could not be read"); await save(k); hands.changed(); }
      return;
    }
    Object.assign(k, { at: now(), seen: step, lines });
    const worst = lines.find((l) => l.state === "full") ?? lines.find((l) => l.state === "slow");
    if (k.on && worst) {
      k.easy = 0; k.share = Math.max(LEAST, Math.round(k.share * 0.75));
      k.spell ??= { from: now(), line: worst.name, why: worst.state as Spell["why"], low: 100, worst: null };
      k.spell.low = Math.min(k.spell.low, k.share);
      if (worst.delay !== null) k.spell.worst = Math.max(k.spell.worst ?? 0, worst.delay);
    } else if (k.share < 100) {
      k.easy = lines.every((l) => l.state === "easy" || l.state === "unknown") ? k.easy + 1 : 0;
      if (k.easy >= 2) k.share = Math.min(100, Math.round(k.share * 1.25));
      if (k.share === 100) end(k, Math.max(...lines.map((l) => l.delay ?? 0)) || null, EASED);
    }
    await save(k);
    if (k.share !== before) hands.changed();
  });

  const set = (body: z.infer<typeof settings>) => serial(async () => {
    const k = await load();
    Object.assign(k, body);
    if (!k.on && k.share < 100) end(k, null, "then back because it was switched off");
    await save(k); hands.changed();
  });
  const view = async () => { const { on, floorKbps, keep, share, at, spell, past, lines } = await load(), fresh = now() - at < STALE; return { on, floorKbps, keep, share: on && fresh ? share : 100, at: at || null, since: fresh ? spell?.from ?? null : null, lines: fresh ? lines : [], past: past.slice(0, 20) }; };
  app.get("/api/wifi/auto-share", { preHandler: requirePermission("network.manage") }, view);
  app.put("/api/wifi/auto-share", { preHandler: requirePermission("network.manage") }, async (req, reply) => {
    const b = settings.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    await set(b.data);
    return view();
  });
  let timer: NodeJS.Timeout | undefined;
  app.addHook("onClose", async () => clearInterval(timer));
  const review: ReviewSource = { id: ID, name: "Guest speeds", needs: "network.manage", kind: "service", list: async () => ({ items: [], past: (await load()).past }), decide: async () => undefined };
  return { round, set, review, now: () => readAutoShare(db, now()), start() { timer = setInterval(() => void round().catch((error: unknown) => app.log.warn({ error }, "Guest speeds could not be tuned")), MIN).unref(); } };
}
