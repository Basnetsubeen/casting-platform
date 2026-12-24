import type { PrismaClient } from "@prisma/client";
import { isIP } from "node:net";
import { z } from "zod";
import type { Item } from "../availability.js";
import type { UserRecord } from "../users.js";
import { visibility } from "./access.js";

const count = z.number().int().min(0).max(10_000), share = z.number().min(0).max(100);
const name = z.string().min(1).max(80).regex(/^[^\p{Cc}]*$/u);
/** The last 30 days at one hotel. Names and counts only: no address or serial number leaves it. */
export const uptime = z.strictObject({
  at: z.number().int().positive(), known: count, missed: count, unknown: count,
  worst: z.array(z.strictObject({ id: z.string().min(1).max(80), name, percent: share, target: share, downMinutes: z.number().min(0).max(1e6) })).max(8),
  /** Switches and access points now. Null when the hotel could not read them. */
  equipment: z.strictObject({ total: count, offline: count, unknown: count }).nullable(),
  simulated: z.literal(true).optional(),
}).refine((u) => u.missed <= u.known);
export type Uptime = z.infer<typeof uptime>;

export function uptimeSample(items: Item[], equipment: { status: string }[] | null, now: number): Uptime {
  const known = items.filter((i) => i.percent !== null), missed = known.filter((i) => !i.met), n = (status: string) => equipment!.filter((e) => e.status === status).length;
  return uptime.parse({
    at: now, known: known.length, missed: missed.length, unknown: items.length - known.length,
    worst: missed.sort((a, b) => a.percent! - b.percent!).slice(0, 8).map((i) => ({ id: i.kind === "service" ? i.id : "equipment", name: isIP(i.name) ? "Switch or access point" : i.name, percent: i.percent, target: i.target, downMinutes: i.downMinutes })),
    equipment: equipment && { total: equipment.length, offline: n("offline"), unknown: n("unknown") },
  });
}

export const searchUptime = z.strictObject({
  q: z.string().trim().max(100).default(""), filter: z.enum(["all", "missed", "down", "missing"]).default("all"), page: z.coerce.number().int().min(1).max(100_000).default(1),
});
type Row = { id: string; name: string; brand: string | null; region: string; received: Date | null; sample: unknown };

export function summarizeUptime(rows: Row[], input: z.infer<typeof searchUptime>, now: number) {
  const equipment = { total: 0, offline: 0, unknown: 0 }, common = new Map<string, number>();
  const all = rows.map((row) => {
    const parsed = uptime.safeParse(row.sample), base = { id: row.id, name: row.name, brand: row.brand, region: row.region };
    // A late report is missing information. It is neither a good month nor a bad one.
    if (!parsed.success || !row.received || now - +row.received > 180_000 || now - parsed.data.at > 1_200_000)
      return { ...base, flag: "missing" as const, known: null, missed: null, unknown: null, worst: [], equipment: null };
    const { at: _, ...s } = parsed.data;
    if (s.equipment) for (const k of ["total", "offline", "unknown"] as const) equipment[k] += s.equipment[k];
    for (const n of new Set(s.worst.filter((w) => w.id !== "equipment").map((w) => w.name))) common.set(n, (common.get(n) ?? 0) + 1);
    return { ...base, ...s, flag: s.missed ? ("missed" as const) : s.known ? null : ("unchecked" as const) };
  });
  const is = { all: () => true, missed: (r) => !!r.missed, down: (r) => !!r.equipment?.offline, missing: (r) => r.flag === "missing" } satisfies Record<typeof input.filter, (r: (typeof all)[number]) => boolean>;
  const matches = all.filter(is[input.filter]).sort((a, b) => (b.missed ?? -1) - (a.missed ?? -1) || (b.equipment?.offline ?? 0) - (a.equipment?.offline ?? 0) || a.name.localeCompare(b.name));
  const n = (f: keyof typeof is) => all.filter(is[f]).length;
  return {
    hotels: all.length, reporting: all.length - n("missing"), missing: n("missing"), missed: n("missed"), down: n("down"), met: all.filter((r) => r.flag === null).length, simulated: all.filter((r) => "simulated" in r && r.simulated).length,
    equipment, common: [...common].map(([name, hotels]) => ({ name, hotels })).sort((a, b) => b.hotels - a.hotels || a.name.localeCompare(b.name)).slice(0, 6),
    total: matches.length, rows: matches.slice((input.page - 1) * 25, input.page * 25),
  };
}

export async function readUptime(db: PrismaClient, user: UserRecord, input: z.infer<typeof searchUptime>) {
  const rows = await db.$queryRaw<Row[]>`
    SELECT id,name,brand,region,received,CASE WHEN "keyHash" IS NOT NULL THEN "healthReport"->'uptime' END AS sample
    FROM "FleetHotel" ${visibility(user).sql()}`;
  const q = input.q.toLowerCase();
  return summarizeUptime(q ? rows.filter((r) => [r.name, r.brand, r.id, r.region].some((v) => v?.toLowerCase().includes(q))) : rows, input, Date.now());
}
