import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from "fastify";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import type { Findings } from "../investigate.js";
import { visibility } from "./access.js";
import { diagnose, patterns, type Row as Gate } from "./diagnose.js";
import { gateway } from "./gateway.js";
import { reportLifetime } from "./guest-policy.js";
import { place } from "./place.js";
import { wmoText } from "../local-info/providers.js";

const count = z.number().int().min(0).max(100_000), text = (max: number) => z.string().min(1).max(max).regex(/^[^\p{Cc}]*$/u);
const LEVELS = ["critical", "high", "medium", "low"] as const;
const cause = z.strictObject({
  /** The same text at two hotels means the same trouble. Left out when it can only be this hotel's own. */
  key: text(120).optional(),
  product: z.enum(["gateway", "casting", "tv", "security", "system"]), level: z.enum(LEVELS), sure: z.enum(["certain", "likely", "possible"]),
  title: text(200), first: text(300).optional(), since: z.number().int().positive().nullable(), explains: count,
});
/** What is wrong at one hotel, already traced to its causes there. */
export const causes = z.strictObject({ at: z.number().int().positive(), problems: count, total: count, missing: z.number().int().min(0).max(10), rows: z.array(cause).max(20) });
export type Causes = z.infer<typeof causes>;
type Cause = z.infer<typeof cause>;

const SHARED = new Set(["firmware", "model", "fault", "wifi", "channels", "repair", "alert"]);
const tidy = (v: string, max: number) => v.replace(/\p{Cc}+/gu, " ").replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "an address").replace(/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, "a device").trim().slice(0, max);

/** Titles and first steps only: no address, no guest and no list of rooms leaves the hotel. */
export function causesSample(found: Findings, now: number): Causes {
  return causes.parse({ at: now, problems: Math.min(found.problems, 100_000), total: found.cases.length, missing: found.missing.length,
    rows: found.cases.slice(0, 20).map((c) => ({ ...(SHARED.has(c.kind) ? { key: tidy(c.id, 120) } : {}), product: c.product, level: c.level, sure: c.sure, title: tidy(c.title, 200), ...(c.steps[0] ? { first: tidy(c.steps[0].text, 300) } : {}), since: c.since === null ? null : Math.round(c.since), explains: c.explains })) });
}

export type Hotel = Gate & { score: number | null; issues: boolean; enrolled: boolean; causes: unknown; place?: unknown };
type State = "silent" | "waiting" | "revoked" | "bad" | "warn" | "ok";
export type FleetCause = Omit<Cause, "key" | "explains"> & { id: string; hotels: { id: string; name: string }[]; count: number; explains: number };
const RANK: State[] = ["silent", "bad", "warn", "waiting", "ok", "revoked"], WALL = 1000, LIST = 60, NAMED = 12;
const plural = (title: string) => { const t = title.replace(/\b\d[\d,]* (?=Chromecast|TV|device|room)/g, ""); return t[0].toUpperCase() + t.slice(1); };

/** Every hotel's causes on one list. The same cause at several hotels is one row, because one fix may clear them all. */
export function summarize(hotels: Hotel[], now: number) {
  const names = new Map(hotels.map((h) => [h.id, h.name])), named = (ids: string[]) => ({ hotels: ids.slice(0, NAMED).map((id) => ({ id, name: names.get(id)! })), count: ids.length });
  const silent = new Set(hotels.filter((h) => h.enrolled && h.received && now - +h.received > reportLifetime).map((h) => h.id));
  const known = new Map<string, Causes>(), out: FleetCause[] = [], enrolled = hotels.filter((h) => h.enrolled);
  let old = 0;
  for (const h of enrolled) {
    if (!h.received || silent.has(h.id)) continue;
    const parsed = causes.safeParse(h.causes);
    if (parsed.success && now - parsed.data.at <= reportLifetime) known.set(h.id, parsed.data); else old++;
  }

  // What several hotels share comes first: it explains hotels that would each look like a fault of their own.
  const left = new Set(silent);
  for (const p of patterns(enrolled, enrolled.map((h) => diagnose(h, now)), now)) {
    p.hotels.forEach((id) => left.delete(id));
    out.push({ id: p.key + ":" + (p.region ?? p.release ?? ""), product: "gateway", level: p.key === "release" ? "high" : "critical", sure: "likely", title: p.region ? `${p.title.replace("one region", p.region)}` : p.title, first: p.detail, since: null, explains: p.hotels.length, ...named(p.hotels) });
  }
  const gone = [...left].sort((a, b) => names.get(a)!.localeCompare(names.get(b)!));
  if (gone.length) out.push({ id: "silent", product: "gateway", level: "critical", sure: "certain", title: gone.length === 1 ? names.get(gone[0])! + " stopped reporting" : `${gone.length} hotels stopped reporting`, first: "Call the hotel. Ask what colour the status light is and whether guests have internet.",
    since: Math.min(...hotels.filter((h) => left.has(h.id)).map((h) => +h.received!)), explains: gone.length, ...named(gone) });

  const groups = new Map<string, { hotel: string; c: Cause }[]>();
  for (const [id, { rows }] of known) rows.forEach((c, i) => { const k = c.key ? "same:" + c.key : `one:${id}:${i}`; groups.set(k, [...(groups.get(k) ?? []), { hotel: id, c }]); });
  for (const [id, rows] of groups) {
    const ids = [...new Set(rows.map((r) => r.hotel))], top = rows.reduce((a, b) => (LEVELS.indexOf(b.c.level) < LEVELS.indexOf(a.c.level) || (b.c.level === a.c.level && b.c.explains > a.c.explains) ? b : a)).c, since = rows.flatMap((r) => (r.c.since === null ? [] : [r.c.since]));
    const { key: _, ...rest } = top;
    out.push({ ...rest, id, title: ids.length > 1 ? plural(top.title) : top.title, since: since.length ? Math.min(...since) : null, explains: rows.reduce((n, r) => n + r.c.explains, 0), ...named(ids) });
  }
  out.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || b.count - a.count || b.explains - a.explains || a.title.localeCompare(b.title));

  const wall = hotels.map((h) => {
    const own = known.get(h.id), worst = own?.rows[0], at = place.safeParse(h.place), { weather, ...where } = at.success ? at.data : {} as Partial<z.infer<typeof place>>;
    const state: State = !h.enrolled ? "revoked" : !h.received ? "waiting" : silent.has(h.id) ? "silent" : worst && LEVELS.indexOf(worst.level) < 2 ? "bad" : (worst && worst.level === "medium") || h.issues || (!own && (h.score ?? 100) < 80) ? "warn" : "ok";
    return { id: h.id, name: h.name, region: h.region, state, score: state === "silent" || state === "waiting" || state === "revoked" ? null : h.score, problems: own?.problems ?? null, worst: state === "silent" ? "Stopped reporting" : worst?.title ?? null,
      // Old weather is worse than none.
      place: at.success ? { ...where, ...(weather && h.enrolled && h.received && !silent.has(h.id) ? { weather: { ...weather, text: wmoText(weather.code) } } : {}) } : null };
  }).sort((a, b) => RANK.indexOf(a.state) - RANK.indexOf(b.state) || (b.problems ?? 0) - (a.problems ?? 0) || a.name.localeCompare(b.name));
  return { now, total: hotels.length, reporting: enrolled.length - silent.size - enrolled.filter((h) => !h.received).length, silent: silent.size, old, problems: out.reduce((n, c) => n + c.explains, 0),
    causes: out.slice(0, LIST), causesTotal: out.length, hotels: wall.slice(0, WALL) };
}

export function registerCauses(app: FastifyInstance, db: PrismaClient, read: { preHandler: preHandlerHookHandler }) {
  const search = z.strictObject({ unit: z.string().min(1).max(64).optional(), /** Empty means the hotels without a brand. */ brand: z.string().max(80).transform((v) => v || null).optional() });
  app.get("/api/fleet/now", read, async (req: FastifyRequest, reply) => {
    const q = search.safeParse(req.query);
    if (!q.success) return reply.badRequest("Invalid filters.");
    // A viewer may not see the gateways, so for them only the silence counts.
    const { brand, ...at } = q.data, own = req.account!.role !== "VIEWER";
    const rows = await db.$queryRaw<(Omit<Hotel, "gateway"> & { gateway: unknown })[]>`
      SELECT id, name, region, received, "healthScore" AS score, issues, "healthSimulated" AS simulated, "keyHash" IS NOT NULL AS enrolled, "healthReport"->'gateway' AS gateway, "healthReport"->'causes' AS causes, inventory->'place' AS place
      FROM "FleetHotel" ${visibility(req.account!, at).sql(brand)}`;
    return reply.header("Cache-Control", "no-store").send(summarize(rows.map((r) => { const g = own ? gateway.safeParse(r.gateway) : null; return { ...r, gateway: g?.success ? g.data : null }; }), Date.now()));
  });
}
