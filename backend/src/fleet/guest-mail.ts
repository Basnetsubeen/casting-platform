import { Prisma, type PrismaClient, type FleetIncident } from "@prisma/client";
import { smtp, type Send } from "../alerts/email.js";
import { smtpTransport, enqueue } from "./notifications.js";
import {
  simulationOnly,
  reportingService,
  overdue,
  hotelPlan,
  nextReport,
  reportContent,
  serviceNames,
  type Plan,
} from "./guest-policy.js";

type Tx = Prisma.TransactionClient;
type Kind = "opening" | "escalation" | "report";
type Job = {
  id: string;
  hotelId: string;
  kind: Kind;
  version: number;
  recipient: number;
  attempts: number;
  incident: string | null;
  scheduled: Date;
};
type Incident = Pick<FleetIncident, "service" | "id" | "simulated" | "hotelId">;
function targets(plan: Plan, kind: Kind, incident?: Incident) {
  const s = plan.settings;
  if (kind === "report") return s.report.recipients;
  if (kind === "escalation") return s.escalation;
  const team = s.teams[incident!.service.slice(6) as keyof typeof s.teams];
  return team?.length ? team : s.primary;
}
async function audit(tx: Tx, id: string, event: string, status = 200) {
  await tx.auditEvent.create({
    data: {
      method: "AUTO",
      username: "Fleet automation",
      route: "/fleet/guest-mail",
      target: id + " · " + event,
      status,
    },
  });
}
async function queue(tx: Tx, plan: Plan, kind: Kind, scheduled: Date, simulation: boolean, i?: Incident) {
  const { hotelId, version } = plan;
  const key = kind + "-" + hotelId + "-" + (i?.id ?? scheduled.toISOString());
  const state = simulation ? "suppressed" : "pending";
  const rows = targets(plan, kind, i).map(
    (_, index) => Prisma.sql`(${key + "-" + index},${hotelId},${version},
   ${kind},${i?.id ?? null},${index},${scheduled},${scheduled},${state},${scheduled})`,
  );
  if (!rows.length) return;
  const count =
    await tx.$executeRaw`INSERT INTO "GuestDelivery" (id,"hotelId",version,kind,incident,recipient,scheduled,due,state,updated)
   VALUES ${Prisma.join(rows)} ON CONFLICT DO NOTHING`;
  if (count)
    await audit(tx, key, simulation ? "Simulation suppressed" : "Queued for " + count + " recipients");
}

export async function notifyGuest(
  tx: Tx,
  plan: Plan,
  i: Incident,
  urgent: boolean,
  fleetEmail: string,
  at: Date,
) {
  if (i.hotelId !== plan.hotelId) throw Error("Mismatched policy");
  if (plan.settings.delivery === "inherit") {
    if (fleetEmail === "all" || (urgent && fleetEmail === "urgent"))
      await enqueue(tx, i.id, urgent, i.simulated);
  } else if (plan.settings.delivery === "hotel") {
    await queue(tx, plan, urgent ? "escalation" : "opening", at, i.simulated, i);
  }
}

// SKIP LOCKED allows several hub workers. Advance the schedule and queue
// its recipients in the same transaction. Missed days never cause a mail flood.
export async function scheduleReports(db: PrismaClient, at = new Date()) {
  return db.$transaction(async (tx) => {
    const plans = await tx.$queryRaw<(Plan & { simulation: boolean; active: boolean })[]>`
    SELECT p.*, (h."healthSimulated" OR coalesce(h."healthReport"->'journeys'->>'simulated','false')='true') AS simulation,
      h."keyHash" IS NOT NULL AS active
    FROM "HotelGuestPolicy" p JOIN "FleetHotel" h ON h.id=p."hotelId"
    WHERE p."nextReport"<=${at} ORDER BY p."nextReport" LIMIT 50 FOR UPDATE OF p SKIP LOCKED`;
    for (const p of plans) {
      const due = p.nextReport!;
      const next = await nextReport(tx, p.settings.report, at);
      if (p.active && p.settings.report.frequency !== "off") {
        // Don't turn an expired simulation flag into a live email.
        await queue(tx, p, "report", due, p.simulation || (await simulationOnly(tx, p.hotelId, at)));
      }
      await tx.$executeRaw`UPDATE "HotelGuestPolicy" SET "nextReport"=${next} WHERE "hotelId"=${p.hotelId}`;
    }
    return plans.length;
  });
}

async function prepare(db: PrismaClient, j: Job, enabled: boolean, at: Date) {
  const plan = await hotelPlan(db, j.hotelId);
  if (plan.version !== j.version) return;
  const hotel = await db.fleetHotel.findUnique({
    where: { id: j.hotelId },
    select: { name: true, received: true, keyHash: true, healthSimulated: true, healthReport: true },
  });
  if (
    !hotel?.keyHash ||
    hotel.healthSimulated ||
    (hotel.healthReport as { journeys?: { simulated?: boolean } } | null)?.journeys?.simulated
  )
    return;
  const s = plan.settings;
  let title: string, body: string, recipient: string;
  if (j.kind === "report") {
    if (s.report.frequency === "off" || +at - +j.scheduled >= 86400000) return;
    title = s.report.frequency === "weekly" ? "Weekly guest experience" : "Daily guest experience";
    recipient = s.report.recipients[j.recipient];
    body = await reportContent(db, j.hotelId, false, j.scheduled, s.report.frequency === "weekly");
  } else {
    if (!enabled || !s.enabled || s.delivery !== "hotel" || !j.incident || +at - +j.scheduled >= 3600000)
      return;
    const i = await db.fleetIncident.findUnique({ where: { id: j.incident } });
    if (
      !i ||
      i.hotelId !== j.hotelId ||
      i.closed ||
      i.ackAt ||
      i.simulated ||
      !!i.escalated !== (j.kind === "escalation")
    )
      return;
    if (i.goodAt) return;
    if (i.service === reportingService) {
      if (!overdue(hotel.received, at, s.silenceMinutes)) return;
    } else {
      const sample = (hotel.healthReport as { journeys?: { at: number } } | null)?.journeys;
      if (!sample || +at - sample.at > 180000 || sample.at > +at + 10000) return;
    }
    recipient = targets(plan, j.kind, i)[j.recipient];
    title =
      (i.escalated ? "Escalation" : i.service === reportingService ? "Fleet alert" : "Guest alert") +
      " · " +
      serviceNames[i.service.slice(6)];
    body =
      i.reason + "\nOpened " + i.opened.toISOString() + "\n\nReview this incident in Fleet → Automation.";
  }
  if (!recipient) return;
  const subject = "[" + hotel.name.replace(/[\r\n]/g, " ") + "] " + title;
  const text = subject + "\n" + j.hotelId + "\n\n" + body;
  const html =
    '<pre style="white-space:pre-wrap;font:15px/1.6 sans-serif">' +
    text.replace(/[&<>]/g, (c) => "&#" + c.charCodeAt(0) + ";") +
    "</pre>";
  return { recipient, message: { subject, text, html } };
}

// A single address per envelope keeps team addresses private and makes
// each refusal independently retryable. SMTP acceptance is not inbox receipt.
export async function deliverGuest(
  db: PrismaClient,
  enabled: boolean,
  send: Send = smtp,
  env: NodeJS.ProcessEnv = process.env,
  at = new Date(),
) {
  const cfg = smtpTransport.safeParse(env);
  if (!cfg.success) return 0;
  const t = cfg.data;
  const jobs = await db.$queryRaw<
    Job[]
  >`UPDATE "GuestDelivery" SET due=${new Date(+at + 180000)},attempts=attempts+1,updated=${at}
 WHERE id IN (SELECT id FROM "GuestDelivery" WHERE state='pending' AND due<=${at}
   ORDER BY CASE WHEN kind='escalation' THEN 0 WHEN kind='opening' THEN 1 ELSE 2 END,due
   LIMIT 12 FOR UPDATE SKIP LOCKED) RETURNING *`;
  await Promise.all(
    jobs.map(async (j) => {
      const mail = await prepare(db, j, enabled, at);
      let state = "cancelled";
      if (mail) {
        let ok = false;
        if (j.attempts <= 4) {
          try {
            const rejected = await send(
              {
                host: t.FLEET_SMTP_HOST,
                port: t.FLEET_SMTP_PORT,
                security: t.FLEET_SMTP_PORT === 465 ? "tls" : "starttls",
                user: t.FLEET_SMTP_USER,
                password: t.FLEET_SMTP_PASSWORD,
                from: t.FLEET_SMTP_FROM,
                recipients: [mail.recipient],
                hotelName: "Fleet",
                consoleUrl: "",
                thresholdMinutes: 0,
                warnings: true,
              },
              mail.message,
            );
            ok = !rejected.length;
          } catch {
            /* Never log SMTP credentials or addresses. */
          }
        }
        state = ok ? "accepted" : j.attempts >= 4 ? "failed" : "pending";
      }
      await db.$transaction(async (tx) => {
        const saved = await tx.$executeRaw`UPDATE "GuestDelivery" SET state=${state},updated=${at}
       WHERE id=${j.id} AND state='pending' AND attempts=${j.attempts}`;
        if (saved)
          await audit(
            tx,
            j.id,
            state + " · attempt " + j.attempts,
            state === "pending" || state === "failed" ? 503 : 200,
          );
      });
    }),
  );
  return jobs.length;
}
// Bound work per timer cycle, while clearing bursts from hotels sharing a time zone.
export async function runGuestMail(db: PrismaClient, enabled: boolean) {
  const started = Date.now();
  for (let n = 0; n < 30 && Date.now() - started < 8000; n++) {
    if ((await scheduleReports(db)) < 50) break;
  }
  for (let n = 0; n < 50 && Date.now() - started < 20000; n++) {
    if ((await deliverGuest(db, enabled)) < 12) break;
  }
  await pruneMail(db);
}

export async function pruneMail(db: PrismaClient, at = new Date()) {
  // Expire stale mail even when the relay is offline or has not been configured.
  await db.$executeRaw`UPDATE "GuestDelivery" SET state='expired',updated=${at}
    WHERE id IN (SELECT id FROM "GuestDelivery" WHERE state='pending'
      AND scheduled < CASE WHEN kind='report' THEN ${new Date(+at - 86400000)}::timestamp
                          ELSE ${new Date(+at - 3600000)}::timestamp END
      LIMIT 3000 FOR UPDATE SKIP LOCKED)`;
  await db.$executeRaw`DELETE FROM "GuestDelivery" WHERE id IN (
  SELECT id FROM "GuestDelivery" WHERE updated<${new Date(+at - 31 * 86400000)} ORDER BY updated LIMIT 3000 FOR UPDATE SKIP LOCKED)`;
}
