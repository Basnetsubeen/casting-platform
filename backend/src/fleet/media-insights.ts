import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import type { UserRecord } from "../users.js";
import { defaultRules, type HotelRules } from "./guest-policy.js";
import { problem } from "./history.js";
import { visibility } from "./access.js";
export const mediaQuery = z.strictObject({
  source: z.enum(["live", "simulation"]).default("live"),
  q: z
    .string()
    .trim()
    .max(80)
    .regex(/^[^\0]*$/)
    .default(""),
  page: z.coerce.number().int().positive().max(100000).default(1),
});
type Window = {
  hours: number;
  confirmed: number;
  failed: number;
  expired: number;
  slow: number;
  recovered: number;
  pending: number;
  legacy: boolean;
};
type Limits = Pick<
  HotelRules,
  | "minimumFailures"
  | "minimumTimeouts"
  | "failurePercent"
  | "timeoutPercent"
  | "launchTimeoutPercent"
  | "minimumConfirmed"
  | "slowPercent"
  | "dropPoints"
  | "baselineMinimum"
>;
type Row = Window & { limits: Limits; id: string; name: string; service: string; recent: boolean };
const empty: Window = {
  hours: 0,
  confirmed: 0,
  failed: 0,
  expired: 0,
  slow: 0,
  recovered: 0,
  pending: 0,
  legacy: false,
};
function stats(w: Window) {
  const bad = w.failed + w.expired,
    total = w.confirmed + bad,
    rate = total ? bad / total : null;
  // Wilson bounds keep small samples from dominating the regression queue.
  const p = rate ?? 0,
    n = total || 1,
    z = 1.96,
    c = p + (z * z) / (2 * n),
    margin = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n);
  return { total, bad, rate, low: (c - margin) / (1 + (z * z) / n), high: (c + margin) / (1 + (z * z) / n) };
}
export function assessMedia(a: Window, b: Window, service: string, limits: Limits = defaultRules) {
  const current = stats(a),
    base = stats(b);
  const comparable =
    current.total >= 20 &&
    base.total >= limits.baselineMinimum &&
    a.hours >= 3 &&
    b.hours >= 12 &&
    !a.legacy &&
    !b.legacy;
  const issue = problem(
    { ...a, id: service, unconfirmed: a.expired + a.pending, timedOut: a.expired },
    { ...defaultRules, ...limits },
  );
  const regression =
    comparable &&
    current.bad >= 3 &&
    current.low > base.high &&
    (current.rate! - base.rate!) * 100 >= limits.dropPoints;
  const excess = comparable ? Math.max(0, Math.round(current.bad - current.total * base.rate!)) : null;
  const signal = !a.hours
    ? "No reports"
    : !current.total
      ? "No outcomes"
      : regression
        ? "Regression"
        : issue === "failures" || issue === "timeouts"
          ? issue === "timeouts"
            ? "Timeouts"
            : "Failures"
          : issue === "slow"
            ? "Slow"
            : !comparable
              ? "Limited evidence"
              : "No spike";
  return {
    signal,
    excess,
    rate: current.rate,
    previous: base.rate,
    attempts: current.total,
    priorAttempts: base.total,
  };
}
export async function mediaInsights(
  db: PrismaClient,
  user: UserRecord,
  input: z.infer<typeof mediaQuery>,
  now = Date.now(),
) {
  const hour = 3600000,
    end = Math.floor(now / hour) * hour,
    start = new Date(end - 24 * hour),
    since = new Date(end - 192 * hour),
    sim = input.source === "simulation";
  const rows = await db.$queryRaw<Row[]>`WITH allowed AS (
 SELECT id,name,region,"healthSimulated" FROM "FleetHotel" ${visibility(user).sql()}
 ), sites AS (SELECT * FROM allowed WHERE strpos(lower(concat_ws(' ',name,id,region)),lower(${input.q}))>0),
 totals AS (SELECT j."hotelId",service,hour>=${start} AS recent,count(distinct hour)::int AS hours,
 sum(confirmed)::float8 AS confirmed,sum(failed)::float8 AS failed,sum(slow)::float8 AS slow,sum(recovered)::float8 AS recovered,
 sum(coalesce("timedOut",0))::float8 AS expired,sum(unconfirmed-coalesce("timedOut",0))::float8 AS pending,
 bool_or("timedOut" IS NULL) AS legacy
 FROM "JourneyHour" j JOIN sites s ON s.id=j."hotelId"
 WHERE simulated=${sim} AND hour>=${since} AND hour<${new Date(end)} AND service IN ('cast','launch','iptv')
 GROUP BY 1,2,3)
 SELECT s.id,s.name,v.service,jsonb_build_object(
 'minimumFailures',coalesce((settings->>'minimumFailures')::int,3),
 'minimumTimeouts',coalesce((settings->>'minimumTimeouts')::int,3),
 'timeoutPercent',coalesce((settings->>'timeoutPercent')::int,25),
 'launchTimeoutPercent',coalesce((settings->>'launchTimeoutPercent')::int,80),
 'slowPercent',coalesce((settings->>'slowPercent')::int,25),
 'minimumConfirmed',coalesce((settings->>'minimumConfirmed')::int,10),
 'failurePercent',coalesce((settings->>'failurePercent')::int,5),
 'dropPoints',coalesce((settings->>'dropPoints')::int,2),
 'baselineMinimum',coalesce((settings->>'baselineMinimum')::int,100)) AS limits,t.recent,t.hours,t.confirmed,t.failed,t.expired,t.recovered,t.slow,t.pending,t.legacy
 FROM sites s CROSS JOIN (VALUES ('cast'),('launch'),('iptv')) AS v(service)
 LEFT JOIN "HotelGuestPolicy" gp ON gp."hotelId"=s.id
 LEFT JOIN totals t ON s.id=t."hotelId" AND v.service=t.service
 WHERE s."healthSimulated"=${sim} OR t."hotelId" IS NOT NULL`;
  const groups = new Map<
    string,
    { id: string; name: string; service: string; limits: Limits; current: Window; base: Window }
  >();
  for (const r of rows) {
    const { id, name, service, limits, recent, ...counts } = r,
      key = id + ":" + service;
    const group = groups.get(key) ?? { id, name, service, limits, current: empty, base: empty };
    if (counts.hours) group[recent ? "current" : "base"] = counts;
    groups.set(key, group);
  }
  const items = Array.from(groups.values(), (g) => ({
    ...g,
    ...assessMedia(g.current, g.base, g.service, g.limits),
  }));
  const priority = (s: string) =>
    [
      "Regression",
      "Failures",
      "Timeouts",
      "Slow",
      "No reports",
      "No outcomes",
      "Limited evidence",
      "No spike",
    ].indexOf(s);
  items.sort(
    (a, b) =>
      priority(a.signal) - priority(b.signal) ||
      (b.excess ?? 0) - (a.excess ?? 0) ||
      b.current.failed + b.current.expired - a.current.failed - a.current.expired ||
      a.id.localeCompare(b.id) ||
      a.service.localeCompare(b.service),
  );
  const offset = (input.page - 1) * 24;
  return {
    end,
    rows: items.slice(offset, offset + 24),
    total: items.length,
    missing: items.filter((r) => !r.current.hours).length,
    alerts: items.filter((r) => priority(r.signal) < 4).length,
  };
}
