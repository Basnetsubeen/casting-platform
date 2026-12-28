import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import type { UserRecord } from "../users.js";
import { visibility } from "./access.js";

// The hub accepts counters and a closed event vocabulary, never diagnostic
// text, credentials, trace IDs, MACs or guest-supplied room labels.
export const services = ["wifi", "cast", "launch", "iptv", "room"] as const;
const service = z.enum(services);
const stamp = z.number().int().positive();
const count = z.number().int().min(0).max(12000);
const path = z
  .strictObject({
    id: service,
    holds:count.optional(),
    confirmed: count,
    failed: count,
    pending: count,
    unconfirmed: count,
    timedOut: count.optional(),
    slow: count,
    recovered: count,
    retried: count,
    restored: count,
    p95: z.number().int().min(0).max(300000).nullable(),
  })
  .refine((p) => (p.timedOut ?? 0) <= p.unconfirmed && p.recovered <= p.confirmed && p.slow <= p.confirmed && p.restored <= p.retried);
export const summary = z.strictObject({
  at: stamp,
  simulated: z.literal(true).optional(),
  retryEnabled: z.boolean(),
  profile: z.string().regex(/^(default|burst-(wifi|room|cast|iptv)|early-(room|wifi))$/).optional(),
  paths: z
    .array(path)
    .min(1)
    .max(5)
    .refine((ps) => new Set(ps.map((p) => p.id)).size === ps.length),
});
const event = z.strictObject({
  path: service,
  at: stamp,
  room: z.string().min(1).max(128).nullable(),
  result: z.enum(["failed", "recovered", "unconfirmed", "timedOut", "slow"]),
});
const events = z.array(event).max(250);
export type JourneyEvent = z.infer<typeof event>;
export const journeyReport = summary.extend({ events }).superRefine((s, ctx) => {
  const counts = new Map(s.paths.map((p) => [p.id, { ...p }]));
  for (const e of s.events) {
    const p = counts.get(e.path);
    if (!p || e.at > s.at || e.at <= s.at - 900000 ||
        (e.result === "timedOut"
          ? p.timedOut === undefined || --p.timedOut < 0 || --p.unconfirmed < 0
          : --p[e.result] < 0)) {
      ctx.addIssue({ code: "custom", message: "Invalid journey evidence" });
      break;
    }
  }
});
export type JourneyReport = z.infer<typeof journeyReport>;
export const journeySearch = z.strictObject({
  q: z.string().trim().max(100).default(""),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  source: z.enum(["all", "live", "simulated"]).default("all"),
  service: z.enum(["all", ...services]).default("all"),
  filter: z.enum(["all", "failed", "slow", "unconfirmed", "timedOut", "recovered", "missing"]).default("all"),
});
type Hotel = {
  id: string;
  name: string;
  region: string;
  brand: string | null;
  received: Date | null;
  summary: unknown;
};
function current(row: Hotel, now: number) {
  if (!row.received || now - +row.received > 180000 || +row.received > now + 10000) return;
  const s = summary.safeParse(row.summary);
  if (s.success && now - s.data.at <= 180000 && s.data.at <= now + 10000) return s.data;
}
export function compareJourneys(hotels: Hotel[], input: z.infer<typeof journeySearch>, now: number) {
  const needle = input.q.toLowerCase();
  const rows = [];
  let failed = 0,
    confirmed = 0,
    recovered = 0,
    unconfirmed = 0,
    slow = 0,
    reporting = 0,
    simulated = 0;
  for (const row of hotels) {
    if (needle && ![row.id, row.name, row.region, row.brand].some((s) => s?.toLowerCase().includes(needle)))
      continue;
    const sample = current(row, now);
    if (
      (input.source === "live" && (!sample || sample.simulated)) ||
      (input.source === "simulated" && !sample?.simulated)
    )
      continue;
    const paths = sample?.paths.filter((p) => input.service === "all" || p.id === input.service);
    const observed = !!paths?.length;
    const n = {
      failed: 0,
      confirmed: 0,
      recovered: 0,
      unconfirmed: 0,
      timedOut: 0,
      slow: 0,
      pending: 0,
      retried: 0,
      restored: 0,
    };
    for (const p of paths ?? []) for (const k of Object.keys(n) as (keyof typeof n)[]) n[k] += p[k] ?? 0;
    if (input.filter === "missing" ? observed : input.filter !== "all" && !n[input.filter]) continue;
    if (observed) reporting++;
    if (sample?.simulated) simulated++;
    failed += n.failed;
    confirmed += n.confirmed;
    recovered += n.recovered;
    slow += n.slow;
    unconfirmed += n.unconfirmed;
    rows.push({
      id: row.id,
      name: row.name,
      brand: row.brand,
      region: row.region,
      at: observed ? sample?.at : null,
      simulated: sample?.simulated,
      ...n,
      p95: paths?.length === 1 ? paths[0].p95 : null,
    });
  }
  rows.sort(
    (a, b) =>
      b.failed - a.failed ||
      b.timedOut - a.timedOut ||
      b.unconfirmed - a.unconfirmed ||
      b.slow - a.slow ||
      b.recovered - a.recovered ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
  return {
    total: rows.length,
    reporting,
    simulated,
    failed,
    confirmed,
    recovered,
    slow,
    unconfirmed,
    rows: rows.slice((input.page - 1) * 25, input.page * 25),
  };
}
export async function listJourneys(db: PrismaClient, user: UserRecord, input: z.infer<typeof journeySearch>) {
  const scope = visibility(user).sql();
  const rows = await db.$queryRaw<Hotel[]>`
   SELECT id,name,brand,region,received, CASE WHEN "keyHash" IS NOT NULL THEN "healthReport"->'journeys' END AS summary
   FROM "FleetHotel" ${scope}`;
  return compareJourneys(rows, input, Date.now());
}
export async function detailJourneys(db: PrismaClient, user: UserRecord, id: string) {
  const scope = visibility(user, { site: id }).sql();
  const [row] = await db.$queryRaw<(Hotel & { events: unknown })[]>`
   SELECT id,name,brand,region,received, CASE WHEN "keyHash" IS NOT NULL THEN "healthReport"->'journeys' END AS summary,
      CASE WHEN "keyHash" IS NOT NULL THEN inventory->'journeyEvents' END AS events
   FROM "FleetHotel" ${scope}`;
  if (!row) return null;
  const s = current(row, Date.now());
  const parsed = s && journeyReport.safeParse({ ...s, events: row.events });
  return { id: row.id, name: row.name, sample: parsed?.success ? parsed.data : null };
}
