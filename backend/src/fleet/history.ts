import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import type { UserRecord } from "../users.js";
import { defaultRules } from "./guest-policy.js";
import { visibility } from "./access.js";
import { services } from "./journeys.js";

const hourMs = 3600000;
const count = z.number().int().min(0).max(10000000);
const row = z
  .strictObject({
    service: z.enum(services),
    hour: z.number().int().positive(),
    confirmed: count,
    failed: count,
    slow: count,
    recovered: count,
    unconfirmed: count,
    timedOut: count.optional(),
  })
  .refine((r) => (r.timedOut ?? 0) <= r.unconfirmed && r.recovered <= r.confirmed && r.slow <= r.confirmed);
export const hourly = z.strictObject({
  run: z.uuid(),
  rows: z
    .array(row)
    .min(1)
    .max(10)
    .refine((rows) => new Set(rows.map((r) => r.hour + r.service)).size === rows.length),
});
export type Hourly = z.infer<typeof hourly>;

// A restarted process has its own counter set. Retries, duplicate reports and
// the previous hour's final flush can never add the same counters twice.
export async function saveHours(tx: Prisma.TransactionClient, id: string, simulated: boolean, h: Hourly) {
  const values = h.rows.map(
    (r) => Prisma.sql`(${id},${simulated},${new Date(r.hour)},${r.service},${h.run}::uuid,
     ${r.confirmed},${r.failed},${r.slow},${r.recovered},${r.unconfirmed},${r.timedOut ?? null})`,
  );
  await tx.$executeRaw`INSERT INTO "JourneyHour" AS j
    ("hotelId",simulated,hour,service,run,confirmed,failed,slow,recovered,unconfirmed,"timedOut")
    VALUES ${Prisma.join(values)}
    ON CONFLICT ("hotelId",simulated,hour,service,run) DO UPDATE SET
    confirmed=excluded.confirmed,failed=excluded.failed,slow=excluded.slow,
    recovered=excluded.recovered,unconfirmed=excluded.unconfirmed,"timedOut"=coalesce(excluded."timedOut",j."timedOut")
    WHERE excluded.confirmed>=j.confirmed AND excluded.failed>=j.failed AND excluded.slow>=j.slow
      AND excluded.recovered>=j.recovered AND excluded.unconfirmed>=j.unconfirmed
      AND (excluded."timedOut" IS NULL OR j."timedOut" IS NULL OR excluded."timedOut">=j."timedOut")
      AND (excluded."timedOut" IS DISTINCT FROM j."timedOut" OR (excluded.confirmed,excluded.failed,excluded.slow,excluded.recovered,excluded.unconfirmed)
        <> (j.confirmed,j.failed,j.slow,j.recovered,j.unconfirmed))`;
}
export async function pruneHours(db: PrismaClient, now: number) {
  return db.$executeRaw`DELETE FROM "JourneyHour" WHERE ctid IN
    (SELECT ctid FROM "JourneyHour" WHERE hour<${new Date(now - 61 * 24 * hourMs)}
    ORDER BY hour LIMIT 5000 FOR UPDATE SKIP LOCKED)`;
}

type Counts = { confirmed: number; failed: number; slow: number; recovered: number; unconfirmed: number };
const blank = (): Counts => ({ confirmed: 0, failed: 0, slow: 0, recovered: 0, unconfirmed: 0 });
function add(a: Counts, b: Counts) {
  a.confirmed += b.confirmed;
  a.failed += b.failed;
  a.slow += b.slow;
  a.recovered += b.recovered;
  a.unconfirmed += b.unconfirmed;
}
export function problem(p: Counts & {id?:string;timedOut?:number},cfg=defaultRules) {
  const total = p.failed + p.confirmed;
  if (p.failed >= cfg.minimumFailures && p.failed * 100 >= total*cfg.failurePercent) return "failures";
  const expired=p.timedOut ?? 0;
  const limit=p.id==="launch" ? cfg.launchTimeoutPercent : cfg.timeoutPercent;
  if (expired>=cfg.minimumTimeouts && expired*100>=(total+expired)*limit) return "timeouts";
  if (p.confirmed >= cfg.minimumConfirmed && p.slow * 100 >= p.confirmed*cfg.slowPercent) return "slow";
}
export const historySearch = z.strictObject({
  q: z
    .string()
    .trim()
    .max(100)
    .refine((q) => !q.includes("\0"))
    .default(""),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  service: z.enum(["all", ...services]).default("all"),
  source: z.enum(["all", "live", "simulated"]).default("all"),
  range: z.enum(["24h", "7d", "30d"]).default("24h"),
  alerts: z.enum(["all", "open"]).default("all"),
});
type Input = z.infer<typeof historySearch>;
type Entry = Counts & {
  id: string;
  simulated: boolean;
  hour: Date;
  service: string;
  failures: number;
  slowHours: number;
  timeouts: number;
  lastTimeout: Date | null;
  lastFailed: Date | null;
  lastSlow: Date | null;
};
type Site = {
  id: string;
  name: string;
  region: string;
  brand: string | null;
  simulated: boolean;
  total: number;
};
type Notice = {
  hotelId: string;
  simulated: boolean;
  service: string;
  reason: string;
  opened: Date;
  ackAt: Date | null;
  escalated: Date | null;
  status: string;
};
export async function history(db: PrismaClient, user: UserRecord, input: Input, now = Date.now()) {
  const scope = visibility(user).sql();
  const n = input.range === "24h" ? 24 : input.range === "7d" ? 7 : 30;
  const width = input.range === "24h" ? hourMs : 24 * hourMs;
  const end = (Math.floor(now / hourMs) + 1) * hourMs;
  const start = end - n * width,
    previous = start - n * width;
  const path = input.service === "all" ? Prisma.empty : Prisma.sql`AND service=${input.service}`;
  const alarms =
    input.service === "all"
      ? Prisma.sql`service LIKE 'guest-%'`
      : Prisma.sql`service=${"guest-" + input.service}`;
  const kind =
    input.source === "all" ? Prisma.empty : Prisma.sql`AND s.simulated=${input.source === "simulated"}`;
  // Page the scoped hotels first. A 60-day comparison reads counters only for
  // these hotels. Keep a site's live and simulation series entirely separate.
  const sites = await db.$queryRaw<Site[]>`WITH allowed AS (
    SELECT id,name,region,brand,"keyHash" IS NOT NULL AS active FROM "FleetHotel" ${scope}
  ), matches AS (
    SELECT id,name,region,brand,s.simulated,
      EXISTS(SELECT 1 FROM "FleetIncident" i WHERE i."hotelId"=a.id AND i.simulated=s.simulated AND closed IS NULL AND ${alarms}) AS alert
    FROM allowed a CROSS JOIN (VALUES (true),(false)) AS s(simulated)
    CROSS JOIN LATERAL (
      SELECT 1 FROM "JourneyHour" j WHERE j."hotelId"=a.id AND j.simulated=s.simulated
        AND hour>=${new Date(previous)} AND hour<${new Date(end)} ${path}
      ORDER BY hour DESC LIMIT 1
    ) AS present
    WHERE active ${kind} AND strpos(lower(concat_ws(' ',a.id,name,region,brand)),lower(${input.q}))>0
  ) SELECT *,count(*) OVER()::int AS total FROM matches WHERE (${input.alerts === "all"} OR alert)
    ORDER BY alert DESC,name,id,simulated LIMIT 20 OFFSET ${(input.page - 1) * 20}`;
  const bounds = { start, end, now, width, total: sites[0]?.total ?? 0 };
  if (!sites.length) return { ...bounds, rows: [] };
  const ids = Prisma.join(sites.map((s) => s.id));
  const [entries, notices] = await Promise.all([
    db.$queryRaw<Entry[]>`WITH hours AS (
      SELECT "hotelId" AS id,simulated,hour,service,sum(confirmed) AS confirmed,
         sum(failed) AS failed,sum(slow) AS slow,sum(recovered) AS recovered,sum(unconfirmed) AS unconfirmed, sum(coalesce("timedOut",0)) AS expired
      FROM "JourneyHour" WHERE "hotelId" IN (${ids}) AND hour>=${new Date(previous)} AND hour<${new Date(end)} ${path}
      GROUP BY "hotelId",simulated,hour,service
    ), bins AS (
      SELECT hours.*, date_bin(${width === hourMs ? "1 hour" : "24 hours"}::interval,hour,${new Date(start)}::timestamp) AS bucket,
        (failed>=coalesce((settings->>'minimumFailures')::int,3)
          AND failed*100>=(confirmed+failed)*coalesce((settings->>'failurePercent')::int,5)) AS failing,
        (confirmed>=coalesce((settings->>'minimumConfirmed')::int,10)
          AND slow*100>=confirmed*coalesce((settings->>'slowPercent')::int,25)) AS delayed,
        (expired>=coalesce((settings->>'minimumTimeouts')::int,3)
          AND expired*100>=(confirmed+failed+expired)*CASE WHEN service='launch'
            THEN coalesce((settings->>'launchTimeoutPercent')::int,80)
            ELSE coalesce((settings->>'timeoutPercent')::int,25) END) AS silent
      FROM hours LEFT JOIN "HotelGuestPolicy" gp ON gp."hotelId"=hours.id
    )
    SELECT id,simulated,bucket AS hour,service,sum(confirmed)::float8 AS confirmed,sum(failed)::float8 AS failed,
      sum(slow)::float8 AS slow,sum(recovered)::float8 AS recovered,sum(unconfirmed)::float8 AS unconfirmed,
      count(*) FILTER(WHERE failing)::int AS failures, max(hour) FILTER(WHERE failing) AS "lastFailed",
      count(*) FILTER(WHERE silent)::int AS timeouts, max(hour) FILTER(WHERE silent) AS "lastTimeout",
      count(*) FILTER(WHERE delayed)::int AS "slowHours", max(hour) FILTER(WHERE delayed) AS "lastSlow"
    FROM bins GROUP BY id,simulated,bucket,service`,
    db.$queryRaw<
      Notice[]
    >`SELECT "hotelId",simulated,service,reason,opened,"ackAt",escalated,status FROM "FleetIncident"
     WHERE "hotelId" IN (${ids}) AND closed IS NULL AND ${alarms} ORDER BY opened DESC`,
  ]);
  const rows = sites.map(({ id, name, region, brand, simulated }) => ({
    id,
    name,
    region,
    brand,
    simulated,
    current: blank(),
    prior: blank(),
    points: Array.from({ length: n }, blank),
    issues: [] as { service: string; problem: string; hours: number; last: number }[],
    notices: notices.filter((i) => i.hotelId === id && i.simulated === simulated),
  }));
  const index = new Map(rows.map((s) => [s.id + "-" + s.simulated, s]));
  for (const e of entries) {
    const item = index.get(e.id + "-" + e.simulated);
    if (!item) continue;
    if (+e.hour < start) {
      add(item.prior, e);
      continue;
    }
    add(item.current, e);
    add(item.points[Math.floor((+e.hour - start) / width)], e);
    for (const [issue, num, last] of [
      ["failures", e.failures, e.lastFailed],
      ["slow", e.slowHours, e.lastSlow],
      ["timeouts",e.timeouts,e.lastTimeout],
    ] as const) {
      if (!last) continue;
      let found = item.issues.find((x) => x.service === e.service && x.problem === issue);
      if (!found) item.issues.push((found = { service: e.service, problem: issue, hours: 0, last: 0 }));
      found.hours += num;
      found.last = Math.max(found.last, +last);
    }
  }
  for (const r of rows) r.issues.sort((a, b) => b.hours - a.hours || b.last - a.last);
  return { ...bounds, rows };
}
