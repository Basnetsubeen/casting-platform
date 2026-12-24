import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { applications, castUsage } from "../casting-insights.js";
import { occupied } from "../guest-services/occupied.js";
import type { UserRecord } from "../users.js";
import { visibility } from "./access.js";

const day = 86400000;
const count = z.number().int().min(0).max(10000000);
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Counts only: no room, guest, device or title leaves the hotel. */
export const casting = z.strictObject({
  at: z.number().int().positive(),
  /** True when this hotel knows which apps were opened. */
  broker: z.boolean(),
  days: z
    .array(
      z.strictObject({
        date: z.iso.date(),
        starts: count,
        rooms: count,
        apps: z.partialRecord(z.enum(applications), count),
      }),
    )
    .max(15)
    .refine((days) => new Set(days.map((d) => d.date)).size === days.length),
  stays: z.strictObject({ occupied: count, cast: count }).refine((s) => s.cast <= s.occupied),
  simulated: z.literal(true).optional(),
});
export type Casting = z.infer<typeof casting>;

/** Two whole weeks and today, for the hub to compare. */
/** What the device manager measured: for each day, how often each app was opened. */
export type Measured = { day: string; apps: Record<string, [number, number]> }[];
const reported = (name: string): (typeof applications)[number] => name === "Screen mirroring" ? "Mirroring" : applications.find((a) => a === name) ?? "Other";
const opened = (days: Measured | null | undefined, date: string) => {
  const out: Record<string, number> = {};
  for (const [name, [starts]] of Object.entries(days?.find((d) => d.day === date)?.apps ?? {})) out[reported(name)] = (out[reported(name)] ?? 0) + starts;
  return out;
};

export async function castingSample(db: PrismaClient, now = Date.now(), measured?: Measured | null): Promise<Casting> {
  const [series, rooms] = await Promise.all([
    castUsage(db, 15, now),
    db.room.findMany({
      where: { isActive: true },
      select: { isActive: true, guestDisplayName: true, reservationId: true, guestDeparture: true, stayId: true },
    }),
  ]);
  const stays = rooms.filter(occupied).map((r) => r.stayId);
  const cast = await db.castSession.findMany({
    where: { stayId: { in: stays } },
    distinct: ["stayId"],
    select: { stayId: true },
  });
  // Checked here so a bad counter drops only this section, not the hotel's whole report.
  return casting.parse({
    at: now,
    broker: !!measured || (process.env.CAST_APP_REPORT_TOKEN?.length ?? 0) >= 32,
    days: series.map(({ date, starts, rooms, features }) => ({
      date,
      starts,
      rooms,
      // Measured on the receivers themselves, so it replaces the older reports.
      apps: measured ? opened(measured, date) : Object.fromEntries(
        applications.flatMap((app) => (features["app/" + app] ? [[app, Number(features["app/" + app])]] : [])),
      ),
    })),
    stays: { occupied: stays.length, cast: cast.length },
  });
}

export const searchCasting = z.strictObject({
  q: z.string().trim().max(100).default(""),
  filter: z.enum(["all", "falling", "unused", "missing"]).default("all"),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
type Row = { id: string; name: string; brand: string | null; region: string; received: Date | null; sample: unknown };
type Apps = [string, number][];
const rank = (counts: Record<string, number>): Apps => Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
const sum = (days: { starts: number }[]) => days.reduce((n, d) => n + d.starts, 0);

export function summarizeCasting(rows: Row[], input: z.infer<typeof searchCasting>, now: number) {
  // Today is still filling up, so only complete UTC days are compared.
  const dates = Array.from({ length: 14 }, (_, i) => dateOf(now - (14 - i) * day));
  const daily = new Map(dates.map((d) => [d, 0]));
  const totals: Record<string, number> = {};
  const stays = { occupied: 0, cast: 0, hotels: 0 };
  let withApps = 0, simulated = 0;
  const all = rows.map((row) => {
    const parsed = casting.safeParse(row.sample);
    const base = { id: row.id, name: row.name, brand: row.brand, region: row.region };
    // A late report is missing information, never a week without casting.
    if (!parsed.success || !row.received || now - +row.received > 180000 || now - parsed.data.at > 1200000)
      return { ...base, flag: "missing" as const, week: null, prior: null, apps: null, stays: null };
    const s = parsed.data;
    const within = (from: number, to: number) => s.days.filter((d) => dates.indexOf(d.date) >= from && dates.indexOf(d.date) < to);
    const recent = within(7, 14), week = sum(recent), prior = sum(within(0, 7));
    for (const d of within(0, 14)) daily.set(d.date, daily.get(d.date)! + d.starts);
    const apps: Record<string, number> = {};
    if (s.broker) {
      withApps++;
      for (const d of recent) for (const [app, n] of Object.entries(d.apps)) {
        apps[app] = (apps[app] ?? 0) + n;
        totals[app] = (totals[app] ?? 0) + n;
      }
    }
    if (s.simulated) simulated++;
    if (s.stays.occupied) {
      stays.hotels++;
      stays.occupied += s.stays.occupied;
      stays.cast += s.stays.cast;
    }
    // Below 20 casts a week, a few guests more or less would look like a trend.
    const flag = prior < 20 ? null : !week ? ("unused" as const) : week < prior * 0.7 ? ("falling" as const) : null;
    return { ...base, flag, week, prior, apps: s.broker ? rank(apps).slice(0, 5) : null,
      stays: s.stays.occupied ? s.stays : null, simulated: s.simulated };
  });
  const flagged = (flag: string) => all.filter((r) => r.flag === flag).length;
  const matches = input.filter === "all" ? all : all.filter((r) => r.flag === input.filter);
  const urgent = (r: (typeof all)[number]) => Number(r.flag === "falling" || r.flag === "unused");
  matches.sort((a, b) => urgent(b) - urgent(a) || (b.week ?? -1) - (a.week ?? -1) || a.id.localeCompare(b.id));
  const days = dates.map((date) => ({ date, starts: daily.get(date)! }));
  return {
    hotels: all.length, reporting: all.length - flagged("missing"), missing: flagged("missing"),
    falling: flagged("falling"), unused: flagged("unused"), simulated, withApps,
    days, week: sum(days.slice(7)), prior: sum(days.slice(0, 7)), apps: rank(totals), stays,
    total: matches.length, rows: matches.slice((input.page - 1) * 25, input.page * 25),
  };
}

export async function readCasting(db: PrismaClient, user: UserRecord, input: z.infer<typeof searchCasting>) {
  const rows = await db.$queryRaw<Row[]>`
    SELECT id,name,brand,region,received,CASE WHEN "keyHash" IS NOT NULL THEN "healthReport"->'casting' END AS sample
    FROM "FleetHotel" ${visibility(user).sql()}`;
  const q = input.q.toLowerCase();
  return summarizeCasting(
    q ? rows.filter((r) => [r.name, r.brand, r.id, r.region].some((v) => v?.toLowerCase().includes(q))) : rows,
    input, Date.now());
}
