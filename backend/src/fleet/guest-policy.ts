import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { services } from "./journeys.js";

export const reportingService = "fleet-reporting";
export const reportLifetime = 180000;
export const defaultSilence = 5;

export function overdue(received: Date | null, at: Date, minutes: number) {
  return !!received && minutes > 0 && +at - +received > reportLifetime && +at - +received >= minutes * 60000;
}

export async function simulationOnly(tx: Prisma.TransactionClient, id: string, at: Date) {
  const [row] = await tx.$queryRaw<{ sim: boolean | null }[]>`
    SELECT bool_or(simulated) AND NOT bool_or(NOT simulated) AS sim FROM "JourneyHour"
    WHERE "hotelId"=${id} AND hour>=${new Date(+at - 8 * 86400000)}`;
  return !!row.sim;
}

const addresses = z
  .array(z.string().trim().max(254).pipe(z.email()))
  .max(10)
  .refine((list) => new Set(list.map((v) => v.toLowerCase())).size === list.length, "Duplicate address");
const pct = z.number().int().min(1).max(100);
const zone = z
  .string()
  .max(64)
  .regex(/^[A-Za-z_]+(?:\/[a-zA-Z0-9_+-]+)*$/)
  .refine((v) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: v });
      return true;
    } catch {
      return false;
    }
  });
export const hotelRules = z
  .strictObject({
    enabled: z.boolean(),
    silenceMinutes: z.union([z.literal(0), z.number().int().min(3).max(1440)]).default(defaultSilence),
    failurePercent: pct,
    minimumTimeouts: z.number().int().min(1).max(1000).default(3),
    timeoutPercent: pct.default(25),
    launchTimeoutPercent: pct.default(80),
    minimumFailures: z.number().int().min(1).max(1000),
    slowPercent: pct,
    minimumConfirmed: z.number().int().min(1).max(1000),
    dropPoints: pct,
    baselineMinimum: z.number().int().min(10).max(100000),
    delay: z.number().int().min(1).max(1440).nullable(),
    urgent: z.number().int().min(0).max(100).nullable(),
    delivery: z.enum(["inherit", "off", "hotel"]),
    primary: addresses,
    escalation: addresses,
    teams: z.partialRecord(z.enum([...services, "reporting"] as const), addresses),
    report: z.strictObject({
      frequency: z.enum(["off", "daily", "weekly"]),
      zone,
      weekday: z.number().int().min(1).max(7),
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      recipients: addresses,
    }),
  })
  .superRefine((v, ctx) => {
    if (v.delivery === "hotel" && (!v.primary.length || !v.escalation.length))
      ctx.addIssue({ code: "custom", message: "Enter a primary and an escalation recipient." });
    if (v.report.frequency !== "off" && !v.report.recipients.length)
      ctx.addIssue({ code: "custom", message: "Enter a report recipient." });
  });
export type HotelRules = z.infer<typeof hotelRules>;
export const defaultRules: HotelRules = {
  enabled: true,
  silenceMinutes: defaultSilence,
  failurePercent: 5,
  minimumFailures: 3,
  minimumTimeouts: 3,
  timeoutPercent: 25,
  launchTimeoutPercent: 80,
  slowPercent: 25,
  minimumConfirmed: 10,
  dropPoints: 2,
  baselineMinimum: 100,
  delay: null,
  urgent: null,
  delivery: "inherit",
  primary: [],
  escalation: [],
  teams: {},
  report: { frequency: "off", zone: "UTC", weekday: 1, time: "08:00", recipients: [] },
};
export type Plan = {
  hotelId: string;
  version: number;
  settings: HotelRules;
  actor: string;
  nextReport: Date | null;
};
export async function hotelPlan(tx: Prisma.TransactionClient, id: string): Promise<Plan> {
  const [row] = await tx.$queryRaw<Plan[]>`SELECT * FROM "HotelGuestPolicy" WHERE "hotelId"=${id}`;
  if (row) return { ...row, settings: { ...defaultRules, ...row.settings } };
  return { hotelId: id, version: 0, settings: defaultRules, actor: "Fleet defaults", nextReport: null };
}

// Evaluate wall-clock dates in the hotel's time zone. Never add 24 hours
// to a UTC deadline across a local daylight-saving transition.
export async function nextReport(tx: Prisma.TransactionClient, s: HotelRules["report"], after: Date) {
  if (s.frequency === "off") return null;
  const [row] = await tx.$queryRaw<{ next: Date }[]>`
   WITH days AS (
    SELECT ((${after}::timestamptz AT TIME ZONE ${s.zone})::date + n) AS d
    FROM generate_series(0,8) n
   ), slots AS (
     SELECT (d+${s.time}::time) AT TIME ZONE ${s.zone} AS ts
     FROM days WHERE ${s.frequency === "daily"} OR extract(isodow FROM d)=${s.weekday}
   ) SELECT min(ts) AT TIME ZONE 'UTC' AS next FROM slots WHERE ts>${after}::timestamptz`;
  if (!row?.next) throw Error("Invalid schedule");
  return row.next;
}
export const serviceNames: Record<string, string> = {
  wifi: "Wi-Fi",
  cast: "Casting",
  launch: "Receiver app",
  iptv: "IPTV",
  room: "Room controls",
  reporting: "Hotel reporting",
};
const nextCheck: Record<(typeof services)[number], string> = {
  wifi: "Compare lease allocation and portal acceptance with successful sign-ins on the affected network.",
  cast: "Check room association and discovery before comparing receiver reachability with cast starts.",
  launch: "Check the receiver app heartbeat and launch acknowledgement separately from pairing.",
  iptv: "Compare the primary and backup feed with first-frame confirmation at the TV.",
  room: "Check the room bridge heartbeat and command acknowledgements.",
};
type Outcome = {
  service: string; prior: boolean; hours: number; failedHours: number; confirmed: number;
  failed: number; slow: number; recovered: number; unconfirmed: number; timedOut: number|null;
};

// Reuse the bounded report query. A single busy hour or repeated sensor
// updates in one hour cannot by themselves trigger a recurring-fault review.
export function reviewOutcomes(rows:Outcome[],span:number) {
  const items:{weight:number;text:string}[]=[];
  for(const key of services) {
    const now=rows.find(r=>r.service===key&&!r.prior), prev=rows.find(r=>r.service===key&&r.prior);
    if (!now) continue;
    const total=now.confirmed+now.failed, prior=prev && prev.confirmed+prev.failed;
    const comparable=prev && prior && prior>=30 && total>=30 && Math.min(now.hours,prev.hours)>=span*0.75;
    const shift=comparable ? 100*(now.failed/total-prev!.failed/prior!) : null;
    const evidence=[];
    if(now.failedHours>=2) evidence.push("failures in "+now.failedHours+" distinct hours");
    if(shift!==null && shift>=2) evidence.push("failure rate rose "+shift.toFixed(1)+" percentage points");
    if((now.timedOut??0)>=3) evidence.push(now.timedOut+" unconfirmed timeouts");
    if(!evidence.length) continue;
    items.push({weight:now.failed+(now.timedOut??0),text:serviceNames[key]+" · "+evidence.join(", ")+". "+nextCheck[key]});
  }
  if(!items.length) return [];
  return ["Suggested follow-up", ...items.sort((a,b)=>b.weight-a.weight).slice(0,3).map(i=>i.text),
    "After a change, compare completed journeys and timeouts over the next equivalent period. Confirm coverage first."];
}

export async function reportContent(
  tx: Prisma.TransactionClient,
  id: string,
  simulated: boolean,
  at: Date,
  weekly: boolean,
) {
  const span = weekly ? 168 : 24,
    hour = 3600000;
  const end = Math.floor(+at / hour) * hour,
    start = end - span * hour;
  const gaps = await tx.fleetIncident.count({
    where: {
      hotelId: id,
      service: reportingService,
      simulated,
      opened: { lt: new Date(end) },
      OR: [{ closed: null }, { closed: { gt: new Date(start) } }],
    },
  });
  const rows = await tx.$queryRaw<Outcome[]>`
  SELECT service,hour<${new Date(start)} AS prior,count(DISTINCT hour)::int AS hours,
  (count(DISTINCT hour) FILTER (WHERE failed>0))::int AS "failedHours",sum(confirmed)::float8 AS confirmed,
  sum(failed)::float8 AS failed,sum(slow)::float8 AS slow,sum(recovered)::float8 AS recovered,
  sum(unconfirmed)::float8 AS unconfirmed, CASE WHEN count("timedOut")=count(*) THEN sum("timedOut")::float8 END AS "timedOut"
  FROM "JourneyHour" WHERE "hotelId"=${id} AND simulated=${simulated}
  AND hour>=${new Date(start - span * hour)} AND hour<${new Date(end)} GROUP BY 1,2`;
  const rate = (r?: (typeof rows)[number]) =>
    r && r.confirmed + r.failed ? (100 * r.confirmed) / (r.confirmed + r.failed) : null;
  const lines = services.map((service) => {
    const current = rows.find((r) => r.service === service && !r.prior),
      before = rate(rows.find((r) => r.service === service && r.prior));
    const score = rate(current);
    const label = serviceNames[service] + "  ·  ";
    if (!current) return label + "No measurements";
    const delta = score === null || before === null ? null : Number((score - before).toFixed(1));
    const change =
      delta === null
        ? ""
        : delta === 0
          ? " (no measurable change)"
          : " (" + (delta > 0 ? "+" : "") + delta.toFixed(1) + " pp)";
    return (
      label +
      (score === null ? "No completed journeys" : score.toFixed(1) + "% confirmed" + change) +
      "\n" +
      current.confirmed +
      " confirmed, " +
      current.failed +
      " failed, " +
      current.slow +
      " slow, " +
      current.recovered +
      " auto-recovered, " +
      current.unconfirmed +
      " unconfirmed" + (current.timedOut===null ? "" : " (" + current.timedOut + " timed out)") + "\n" +
      current.hours +
      "/" +
      span +
      " hours with measurements"
    );
  });
  return [
    new Date(start).toISOString().slice(0, 16).replace("T", " ") +
      " – " +
      new Date(end).toISOString().slice(0, 16).replace("T", " ") +
      " UTC",
    "Reporting gaps during this period · " +
      gaps +
      " recorded. A gap means the hub stopped receiving reports. Guest impact is unknown.",
    "Change compares completed journeys with the preceding " + span + " hours. Missing data is excluded.",
    ...reviewOutcomes(rows,span),
    ...lines,
  ].join("\n\n");
}
