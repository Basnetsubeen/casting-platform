import { patch, patchPlan, schedule, filters as imageFilters, imageReport, closePatch } from "./image-security.js";
import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { FleetDevicePolicy, Prisma, PrismaClient, User } from "@prisma/client";
import { z } from "zod";
import { security, securityFindings } from "../alerts/security.js";
import { factorVersion } from "./authority.js";
import { hotelId } from "./access.js";
import { policy } from "./commands.js";
import { holdSupport } from "./containment.js";
import {isDeepStrictEqual} from "node:util";
import {Conflict,equipmentRule,remedy,query,equipmentReport,remedyPlan,policyPlan,saveRule} from "./equipment.js";
import { expire } from "./task-expiry.js";
import type { InventoryCache } from "./inventory-cache.js";

type Tx = Prisma.TransactionClient;
type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
type Baseline = Pick<FleetDevicePolicy, "enabled" | "tv" | "radio" | "cast" | "maxOverdue">;
const settings = z.strictObject({
  enabled: z.boolean(),
  tv: z.boolean(),
  radio: z.boolean(),
  cast: z.boolean(),
  maxOverdue: z.number().int().min(0).max(100),
});
const revision = z.number().int().nonnegative();
const scope = z.string().min(1).max(64);
const reason = z
  .string()
  .trim()
  .min(6)
  .max(240)
  .regex(/^[^\x00-\x1f]+$/);
const request = z.discriminatedUnion("kind", [equipmentRule,remedy,patch,
  z.strictObject({ kind: z.literal("baseline"), scope, revision, settings }),
  z.strictObject({
    kind: z.literal("align"),
    site: hotelId,
    version: revision,
    scope,
    revision,
    access: revision,
  }),
  z.strictObject({ kind: z.literal("hold"), site: hotelId, access: revision }),
]);
type Change = z.infer<typeof request>;
const state = z.enum(["all", "drift", "unknown", "aligned", "unassigned", "held", "simulated", "attention"]);
const filters = z.strictObject({
  q: z.string().trim().max(80).default(""),
  state: state.default("all"),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
const submit = z.strictObject({ change: request, reason });
const decide = z.strictObject({ decision: z.enum(["approve", "reject", "withdraw"]), note: reason });
const media = (x: Baseline) => ({ tv: x.tv, radio: x.radio, cast: x.cast });
const same = (a: ReturnType<typeof media>, b: ReturnType<typeof media>) =>
  a.tv === b.tv && a.radio === b.radio && a.cast === b.cast;
const fresh = (at: number, now: number) => at >= now - 180_000 && at <= now + 10_000;
const stamp = (u: User) =>
  createHash("sha256")
    .update(
      JSON.stringify([u.id, u.username, u.passwordHash, u.privilegeRevision, u.mfaSecret, factorVersion(u.id)]),
    )
    .digest("hex");
const eligible = (u: User | undefined, now: Date): u is User =>
  !!u &&
  u.active &&
  u.role === "ADMINISTRATOR" &&
  (!u.lockedUntil || u.lockedUntil <= now) &&
  !!(u.mfaSecret || factorVersion(u.id));
const effective = (by: Map<string, FleetDevicePolicy>, units: string[]) =>
  [...units]
    .reverse()
    .concat("all")
    .map((id) => by.get(id))
    .find((x) => x?.enabled);

export async function managedDefaults(tx: Tx, units: string[]) {
  return !!(await tx.fleetDevicePolicy.findFirst({
    where: { scope: { in: ["all", ...units] }, enabled: true },
    select: { scope: true },
  }));
}

type Hotel = {
  id: string;
  name: string;
  region: string;
  units: string[];
  accessRevision: number;
  received: Date | null;
  healthSimulated: boolean;
  managerDown: boolean;
  supportHeldAt: Date | null;
  recoveryStatus: string | null;
  faults: number;
  tablets: number;
  overdue: number;
  security: unknown;
  defaults: unknown;
};

export function checkSite(h: Hotel, rule: FleetDevicePolicy | undefined, now: number) {
  const online = !!h.received && fresh(+h.received, now);
  const reading = security.safeParse(h.security);
  const evidence = online && reading.success && fresh(reading.data.at, now) ? reading.data : null;
  const measured = !!evidence && evidence.ssh != null && evidence.denied != null && evidence.login != null;
  const firewall = evidence?.firewall === "drop";
  const integrity = evidence?.changed === 0 && evidence.suspicious === 0;
  const verified = online && h.recoveryStatus === "verified";
  const alerts = evidence
    ? securityFindings(evidence).conditions.filter((c) =>
        ["security:login", "security:denied", "security:ssh"].includes(c.key),
      )
    : [];
  const checks = {
    measured: measured && !alerts.length,
    firewall,
    integrity: integrity && !h.supportHeldAt,
    verified,
  };
  const parsed = policy.safeParse(h.defaults);
  const actual = parsed.success ? parsed.data : null;
  const mismatch = !!(rule && online && actual && !same(rule, actual));
  const overdue = !!(rule && h.tablets > 0 && h.overdue * 100 > rule.maxOverdue * h.tablets);
  const compliance: "unassigned" | "unknown" | "aligned" | "drift" = !rule
    ? "unassigned"
    : !online || !actual || !h.tablets
      ? "unknown"
      : mismatch || overdue
        ? "drift"
        : "aligned";
  const findings: string[] = alerts.map((c) => c.title);
  if (!online) findings.push("No recent report");
  if (h.supportHeldAt) findings.push("Support suspended");
  if (!measured) findings.push("Incomplete sign-in evidence");
  if (!firewall) findings.push(evidence?.firewall === "changed" ? "Firewall changed" : "Firewall unverified");
  if (!integrity)
    findings.push(evidence?.changed || evidence?.suspicious ? "Integrity alert" : "Integrity unverified");
  if (!verified) findings.push("Recovery unverified");
  if (h.managerDown) findings.push("Device manager unavailable");
  if (mismatch) findings.push("iPad defaults differ");
  if (overdue) findings.push("Overdue iPads above limit");
  if (rule && (!actual || !h.tablets)) findings.push("iPad evidence missing");
  return {
    id: h.id,
    name: h.name,
    region: h.region,
    access: h.accessRevision,
    simulated: h.healthSimulated,
    received: h.received,
    online,
    held: !!h.supportHeldAt,
    compliance,
    findings,
    checks,
    actual,
    scope: rule?.scope,
    overdue: h.overdue,
    tablets: h.tablets,
    faults: h.faults,
    correctable: mismatch && !h.supportHeldAt && h.tablets > 0,
  };
}

async function summary(tx: Tx, query: z.infer<typeof filters>, now: number) {
  const rules = await tx.fleetDevicePolicy.findMany({ orderBy: { scope: "asc" } });
  const by = new Map(rules.map((p) => [p.scope, p]));
  // Only pull the relevant JSON subtrees. No room lists, addresses or guest data.
  const hotels = await tx.$queryRaw<Hotel[]>`SELECT id,name,region,units,"accessRevision",received,"supportHeldAt",
    "healthSimulated","managerDown","recoveryStatus",faults,tablets,overdue,
    "healthReport"->'security' AS security, inventory->'configuration'->'policy' AS defaults
    FROM "FleetHotel" WHERE "keyHash" IS NOT NULL ORDER BY name,id`;
  const admins = await tx.user.findMany({
    where: { role: "ADMINISTRATOR", active: true },
    select: { id: true, mfaSecret: true, lockedUntil: true },
  });
  const enrolled = admins.filter((a) => a.mfaSecret || factorVersion(a.id));
  const reviewers = enrolled.filter((a) => !a.lockedUntil || +a.lockedUntil <= now).length;
  const rows = hotels.map((h) => checkSite(h, effective(by, h.units), now));
  const live = rows.filter((h) => !h.simulated);
  const controls = [
    {
      id: "mfa",
      label: "Administrator MFA",
      pass: enrolled.length,
      total: admins.length,
      weight: 20,
      link: "#users",
    },
    {
      id: "review",
      label: "Two available admins",
      pass: reviewers >= 2 ? 1 : 0,
      total: 1,
      weight: 10,
      link: "#users",
    },
    ...(["measured", "firewall", "integrity", "verified"] as const).map((id, i) => ({
      id,
      label: ["Sign-in health", "Firewall default deny", "Clean integrity checks", "Verified recovery"][i],
      pass: live.filter((h) => h.checks[id]).length,
      total: live.length,
      weight: [15, 20, 20, 15][i],
      link: i === 3 ? "#quality" : "#security",
    })),
  ];
  const score = live.length
    ? Math.floor(controls.reduce((sum, c) => sum + (c.total ? (c.pass * c.weight) / c.total : 0), 0))
    : null;
  const counts = {
    aligned: 0,
    drift: 0,
    unknown: 0,
    unassigned: 0,
    held: 0,
    attention: 0,
    simulated: rows.length - live.length,
  };
  for (const r of rows) {
    counts[r.compliance]++;
    if (r.held) counts.held++;
    if (r.findings.length) counts.attention++;
  }
  const q = query.q.toLowerCase();
  const selected = rows.filter(
    (r) =>
      (query.state === "all" ||
        query.state === r.compliance ||
        (query.state === "held" && r.held) ||
        (query.state === "simulated" && r.simulated) ||
        (query.state === "attention" && r.findings.length)) &&
      [r.name, r.region, r.id].some((s) => s.toLowerCase().includes(q)),
  );
  const size = 25;
  return {
    at: now,
    score,
    reviewers,
    controls,
    counts,
    enrolled: hotels.length,
    live: live.length,
    rules,
    total: selected.length,
    size,
    rows: selected.slice((query.page - 1) * size, query.page * size),
  };
}


const unavailable = "The hotel, policy or access changed. Refresh and review the latest evidence.";
async function sitePlan(tx: Tx, change: Extract<Change, { kind: "hold"|"align" }>, now: Date) {
  await tx.$queryRaw`SELECT id FROM "FleetHotel" WHERE id=${change.site} FOR UPDATE`;
  const [h] = await tx.$queryRaw<
    {
      name: string;
      units: string[];
      received: Date | null;
      defaults: unknown;
      tablets: number;
      accessRevision: number;
      healthSimulated: boolean;
    }[]
  >`
    SELECT name,units,received,tablets,"accessRevision","healthSimulated",inventory->'configuration'->'policy' AS defaults
    FROM "FleetHotel" WHERE id=${change.site} AND "keyHash" IS NOT NULL AND "supportHeldAt" IS NULL`;
  if (!h || h.accessRevision !== change.access) throw new Conflict(unavailable);
  if (change.kind === "hold") {
    if (h.healthSimulated)
      throw new Conflict("A support hold needs a live hotel that can report verified recovery.");
    return { before: null, after: null };
  }
  const rule = effective(
    new Map(
      (
        await tx.fleetDevicePolicy.findMany({
          where: { scope: { in: ["all", ...h.units] } },
        })
      ).map((p) => [p.scope, p]),
    ),
    h.units,
  );
  const actual = policy.safeParse(h.defaults);
  if (
    !rule ||
    change.scope !== rule.scope ||
    change.revision !== rule.revision ||
    !h.received ||
    !fresh(+h.received, +now) ||
    !h.tablets ||
    !actual.success ||
    change.version !== actual.data.version ||
    same(actual.data, rule)
  )
    throw new Conflict(unavailable);
  if (await tx.siteLicense.count({ where: { hotelId: change.site, expires: { lte: now } } }))
    throw new Conflict("The hotel license has expired.");
  return { before: actual.data, after: { ...media(rule), version: change.version } };
}
async function plan(tx: Tx, change: Change, now: Date) {
  if(change.kind==="patch")return patchPlan(tx,change,now);
  if(change.kind==="equipment")return policyPlan(tx,change);
  if(change.kind==="remedy")return remedyPlan(tx,change,now);
  if (change.kind !== "baseline") return sitePlan(tx, change, now);
  if (change.scope !== "all" && !(await tx.fleetUnit.count({ where: { id: change.scope } })))
    throw new Conflict("Unit no longer exists.");
  const prior = await tx.fleetDevicePolicy.findUnique({ where: { scope: change.scope } });
  if ((prior?.revision ?? 0) !== change.revision) throw new Conflict(unavailable);
  const before = prior
    ? settings.parse({ ...media(prior), enabled: prior.enabled, maxOverdue: prior.maxOverdue })
    : null;
  if (
    (!change.settings.enabled && !prior?.enabled) ||
    (before && JSON.stringify(before) === JSON.stringify(change.settings))
  )
    throw new Conflict("No policy change to review.");
  return { before, after: change.settings };
}

const payload = z.object({ change: request, before: z.unknown(), after: z.unknown() });
const samePlan = isDeepStrictEqual;
async function audit(tx: Tx, username: string, action: string, id: string, target: string) {
  await tx.auditEvent.create({
    data: {
      username,
      method: "REVIEW",
      route: "/fleet/admin/" + action,
      status: 200,
      target: JSON.stringify({ id, target }),
    },
  });
}

// The reporter polls on a later request. Recheck both authorities and the
// exact baseline before releasing any approved default change to a hotel.
export async function validAlignment(
  tx: Tx,
  job: { id: string; hotelId: string; payload: Prisma.JsonValue; actorId: string },
) {
  const review = await tx.fleetReview.findUnique({ where: { taskId: job.id } });
  if (!review) return false;
  const { change, before, after } = payload.parse(review.plan);
  if ((change.kind !== "align" && change.kind !== "remedy") || review.state !== "approved" || change.site !== job.hotelId) return false;
  await tx.$queryRaw`SELECT id FROM "User" WHERE id IN (${review.requesterId},${job.actorId}) ORDER BY id FOR SHARE`;
  const author = await tx.user.findUnique({ where: { id: review.requesterId } });
  const reviewer = await tx.user.findUnique({ where: { id: job.actorId } });
  const now = new Date();
  if (
    !eligible(author ?? undefined, now) ||
    !author ||
    stamp(author) !== review.requesterStamp ||
    !eligible(reviewer ?? undefined, now) ||
    job.actorId === review.requesterId
  )
    return false;
  try {
    if(change.kind==="remedy"){
      const p=await remedyPlan(tx,change,now);
      return samePlan(p.before,before)&&samePlan(p.after,after)&&samePlan(job.payload,p.command);
    }
    const current = await sitePlan(tx, change, now);
    const command = job.payload as { kind?: string; settings?: unknown };
    return (
      samePlan(before, current.before) &&
      samePlan(after, current.after) &&
      command.kind === "policy" &&
      samePlan(command.settings, current.after)
    );
  } catch (e) {
    if (e instanceof Conflict) return false;
    throw e;
  }
}

export function registerAdminCentre(app: FastifyInstance, db: PrismaClient, guard: Guard, cache?: InventoryCache) {
  const path = "/api/fleet/admin-centre",
    opts = { preHandler: guard };
  app.get(path+"/images",opts,async(req,reply)=>{
    const parsed=imageFilters.safeParse(req.query);
    if(!parsed.success)return reply.badRequest("Check the container filters.");
    return db.$transaction(tx=>imageReport(tx,parsed.data,Date.now()),{isolationLevel:"RepeatableRead",timeout:12000});
  });
  app.post(path+"/images/:id/cancel",opts,async(req,reply)=>{
    const input=z.strictObject({note:reason}).safeParse(req.body);
    const {id}=req.params as {id:string};
    if(!input.success || !z.guid().safeParse(id).success)return reply.badRequest("Record a cancellation reason.");
    return mutate(req,reply,async(tx,actor,now)=>{
      const job=await tx.fleetPatch.findUnique({where:{id}});
      if(!job)throw new Conflict("Patch not found.");
      await closePatch(tx,job,"cancelled",now,actor.username,input.data.note);
      return {state:"cancelled"};
    });
  });
  app.get(path+"/equipment",opts,async(req,reply)=>{
    const parsed=query.safeParse(req.query);
    if(!parsed.success)return reply.badRequest("Check the device filters.");
    return db.$transaction(tx=>equipmentReport(tx,parsed.data,Date.now()),{isolationLevel:"RepeatableRead"});
  });
  app.get(path, opts, async (req, reply) => {
    const input = filters.safeParse(req.query);
    if (!input.success) return reply.badRequest("Check the hotel filters.");
    const now = Date.now();
    return db.$transaction(
      async (tx) => {
        const dashboard = await summary(tx, input.data, now);
        const pending = { state: "pending", expires: { gt: new Date(now) } };
        const [open, recent, count] = await Promise.all([
          tx.fleetReview.findMany({ where: pending, orderBy: { created: "asc" }, take: 50 }),
          tx.fleetReview.findMany({ where: { NOT: pending }, orderBy: { created: "desc" }, take: 25 }),
          tx.fleetReview.count({ where: pending }),
        ]);
        const tasks = await tx.fleetTask.findMany({
          where: { id: { in: recent.flatMap((r) => (r.taskId ? [r.taskId] : [])) } },
          select: { id: true, state: true, outcome: true, expires: true },
        });
        return {
          ...dashboard,
          cache: cache?.available ? "ready" : cache ? "fallback" : "off",
          pending: count,
          reviews: [...open, ...recent].map(({ requesterStamp: _, requesterId, ...r }) => {
            const job = tasks.find((j) => j.id === r.taskId);
            return {
              ...r,
              mine: requesterId === req.account!.id,
              state: r.state === "pending" && +r.expires <= now ? "expired" : r.state,
              task: job && {
                ...job,
                state:
                  +job.expires <= now && job.state === "queued"
                    ? "expired"
                    : +job.expires <= now && job.state === "claimed"
                      ? "unconfirmed"
                      : job.state,
              },
            };
          }),
        };
      },
      { isolationLevel: "RepeatableRead", timeout: 12000 },
    );
  });

  async function mutate(
    req: FastifyRequest,
    reply: FastifyReply,
    work: (tx: Tx, actor: User, now: Date) => Promise<unknown>,
  ) {
    try {
      return await db.$transaction(
        async (tx) => {
          // Same order as organisation moves. Never race an edit to a policy scope.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(813382561)`;
          const now = new Date();
          await tx.$queryRaw`SELECT id FROM "User" WHERE id=${req.account!.id} FOR UPDATE`;
          const actor = await tx.user.findUnique({ where: { id: req.account!.id } });
          if (!actor || !eligible(actor, now)) throw new Conflict("Use an active MFA administrator account.");
          return work(tx, actor, now);
        },
        { timeout: 12000 },
      );
    } catch (e) {
      if (e instanceof Conflict) return reply.conflict(e.message);
      throw e;
    }
  }
  app.post(path + "/reviews", opts, async (req, reply) => {
    const input = submit.safeParse(req.body);
    if (!input.success)
      return reply.badRequest("Describe the change in 6–240 characters and check the requested policy.");
    const { change, reason } = input.data;
    return mutate(req, reply, async (tx, actor, now) => {
      const target = change.kind === "baseline" || change.kind==="equipment" ? change.scope : change.site;
      const openKey = change.kind==="patch" ? "patch/"+target+"/"+change.source : change.kind + "/" + ("family" in change?change.family+"/":"")+target;
      const old = await tx.fleetReview.findUnique({ where: { openKey } });
      if (old) {
        if (old.expires > now) throw new Conflict("A matching request is already awaiting review.");
        await tx.fleetReview.update({ where: { id: old.id }, data: { openKey: null, state: "expired" } });
        await audit(tx, "system", "expire", old.id, target);
      }
      const preview = await plan(tx, change, now);
      const id = randomUUID();
      await tx.fleetReview.create({
        data: {
          id,
          target,
          kind: change.kind,
          plan: { change, ...preview },
          reason,
          openKey,
          requester: actor.username,
          requesterId: actor.id,
          requesterStamp: stamp(actor),
          expires: new Date(+now + 30 * 60_000),
          state: "pending",
        },
      });
      await audit(tx, actor.username, "request", id, target);
      return { id, state: "pending" };
    });
  });
  app.post(path + "/reviews/:id", opts, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const input = decide.safeParse(req.body);
    if (!input.success || !z.guid().safeParse(id).success)
      return reply.badRequest("Choose a decision and record the reason.");
    const { decision, note } = input.data;
    return mutate(req, reply, async (tx, actor, now) => {
      const review = await tx.fleetReview.findUnique({ where: { id } });
      if (!review || review.state !== "pending" || review.expires <= now)
        throw new Conflict("Review has expired or is already closed.");
      if ((actor.id === review.requesterId) !== (decision === "withdraw"))
        throw new Conflict("A different administrator must review this request.");
      const { change, before, after } = payload.parse(review.plan);
      let taskId: string | null = null;
      if (decision === "approve") {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id=${review.requesterId} FOR UPDATE`;
        const author = await tx.user.findUnique({ where: { id: review.requesterId } });
        if (!author || !eligible(author, now) || stamp(author) !== review.requesterStamp)
          throw new Conflict("Requester authority has changed.");
        const current = await plan(tx, change, now);
        if (!samePlan(before, current.before) || !samePlan(after, current.after)) throw new Conflict(unavailable);
        if(change.kind==="patch"){
          const scope=z.object({access:revision,profiles:z.array(z.string())}).parse(current.before);
          await schedule(tx,id,change,scope);
        }else if(change.kind==="equipment"){
          await saveRule(tx,change,actor);
        }else if (change.kind === "baseline") {
          const fields = {
            ...change.settings,
            revision: change.revision + 1,
            updatedAt: now,
            updatedBy: actor.username,
          };
          await tx.fleetDevicePolicy.upsert({
            where: { scope: change.scope },
            create: { scope: change.scope, ...fields },
            update: fields,
          });
        } else if (change.kind === "hold") {
          await holdSupport(tx, change.site, now, "Administrator review " + id, actor.username);
        } else {
          const remedyTask=change.kind==="remedy"?await remedyPlan(tx,change,now):undefined;
          await expire(tx, change.site);
          taskId = randomUUID();
          const job = await tx.fleetTask.createMany({
            data: [
              {
                id: taskId,
                hotelId: change.site,
                actorId: actor.id,
                actor: actor.username,
                kind: "alignment",
                target: remedyTask?.after.text??"Reviewed iPad defaults",
                payload: remedyTask?.command??{ kind: "policy", settings: current.after },
                slot: change.site,
                state: "queued",
                expires: new Date(+now + 90_000),
              },
            ],
            skipDuplicates: true,
          });
          if (!job.count) throw new Conflict("The hotel is busy. Wait for the active task to finish.");
        }
      }
      const state = decision === "approve" ? "approved" : decision === "reject" ? "rejected" : "withdrawn";
      await tx.fleetReview.update({
        where: { id },
        data: { state, reviewer: actor.username, note, taskId, decided: now, openKey: null },
      });
      await audit(tx, actor.username, decision, id, review.target);
      return { state, taskId };
    });
  });
}
