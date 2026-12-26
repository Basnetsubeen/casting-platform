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
  const rows = await tx.$queryRaw<
    {
      service: string;
      prior: boolean;
      hours: number;
      confirmed: number;
      failed: number;
      slow: number;
      recovered: number;
      unconfirmed: number;
      timedOut: number | null;
    }[]
  >`
  SELECT service,hour<${new Date(start)} AS prior,count(DISTINCT hour)::int AS hours,sum(confirmed)::float8 AS confirmed,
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
    ...lines,
  ].join("\n\n");
}
