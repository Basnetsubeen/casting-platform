import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PrismaClient, Prisma } from "@prisma/client";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { refusal, routes, routingAction, routingReport } from "./routing.js";
import { historyFields } from "./commands.js";

type Check = (r: FastifyRequest, s: FastifyReply) => Promise<unknown>;
const hotel = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const patch = routes.partial();
const input = z.strictObject({
  ids: z.array(hotel).min(1).max(100),
  plan: z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("apply"), shared: patch, overrides: z.record(hotel, patch).optional() }),
    z.strictObject({ action: z.literal("confirm"), source: z.guid() }),
    z.strictObject({ action: z.literal("revert"), source: z.guid() }),
    z.strictObject({ action: z.literal("restore"), source: z.guid() }),
  ]),
  review: z.strictObject({ id: z.guid(), digest: z.string().length(64), until: z.number().int() }).optional(),
});
const label = (id: string) => "Routing trial " + id;
type Settings = z.infer<typeof routes>;
type Row = {
  hotelId: string;
  name: string;
  before: Settings;
  rollback?: Settings;
  payload: z.infer<typeof routingAction>;
};

// Avoid fetching room inventories and other unrelated data for every hotel.
type Gateway = {
  id: string;
  name: string;
  enrolled: boolean;
  accessRevision: number;
  supportHeldAt: Date | null;
  received: Date | null;
  routing: unknown;
};
const gateways = (tx: Prisma.TransactionClient, ids: string[]) => tx.$queryRaw<Gateway[]>`
  SELECT id,name,("keyHash" IS NOT NULL) AS enrolled,"supportHeldAt",received,"accessRevision",
         inventory->'configuration'->'routing' AS routing
  FROM "FleetHotel" WHERE id=ANY(${ids}::text[]) ORDER BY id`;
function liveState(h: Gateway | undefined, id: string, payload: unknown, prior: unknown, finished: Date | null) {
  if (!h?.enrolled || !h.received || Date.now() - h.received.getTime() > 180000) return "No recent report";
  const report = routingReport.safeParse(h.routing);
  if (!report.success) return "Routing unavailable";
  const { pending, settings, status } = report.data;
  if (pending?.rollout === id)
    return pending.deadline <= Date.now()
      ? "Deadline passed · refresh"
      : "Trial · " + status + " · " + Math.ceil((pending.deadline - Date.now()) / 1000) + "s remaining";
  if (pending) return "Different trial in progress";
  if (!finished || h.received < finished) return "Awaiting next report";
  const task = routingAction.safeParse(payload);
  if (task.success && task.data.change.action === "apply" && isDeepStrictEqual(task.data.change.settings, settings))
    return "Requested settings active · " + status;
  if (isDeepStrictEqual(routes.safeParse(prior).data, settings)) return "Previous settings active";
  return "Settings changed";
}

export function registerRoutingBatches(
  app: FastifyInstance,
  db: PrismaClient,
  admin: Check,
  expire: (tx: Prisma.TransactionClient, ids: string[]) => Promise<void>,
) {
  const reviewKey = createHmac("sha256", process.env.FLEET_JWT_SECRET || randomBytes(32))
    .update("aurora/routing/review/v1")
    .digest();
  const root = "/api/fleet/hotels/bulk/routing";
  app.get(root, { preHandler: admin }, async () => {
    return db.$queryRaw`SELECT target,actor,MAX(created) AS created FROM "FleetTask"
      WHERE kind='routing' AND target LIKE 'Routing trial %'
      GROUP BY target,actor ORDER BY MAX(created) DESC LIMIT 25`;
  });
  app.get(root + "/:id", { preHandler: admin }, async (req, reply) => {
    const id = z.guid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.badRequest();
    const trial = label(id.data);
    const where = { kind: "routing", target: { in: [trial, "Confirm " + id.data, "Revert " + id.data] } };
    const open = await db.fleetTask.findMany({
      where: { ...where, slot: { not: null }, expires: { lte: new Date() } },
      select: { hotelId: true },
    });
    if (open.length)
      await expire(
        db,
        open.map((h) => h.hotelId),
      );
    const tasks = await db.fleetTask.findMany({
      where,
      orderBy: { created: "desc" },
      select: { ...historyFields, hotelId: true, payload: true, prior: true },
    });
    const current = await gateways(db, [...new Set(tasks.map((t) => t.hotelId))]);
    const byId = new Map(current.map((row) => [row.id, row]));
    return tasks.map(({ payload, prior, ...row }) => ({
      ...row,
      live:
        row.target === trial ? liveState(byId.get(row.hotelId), id.data, payload, prior, row.finished) : undefined,
    }));
  });
  app.post(root, { preHandler: admin }, async (req, reply) => {
    const parsed = input.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(parsed.error.issues[0].message);
    const { plan, ids, review } = parsed.data;
    if (
      new Set(ids).size !== ids.length ||
      (plan.action === "apply" && Object.keys(plan.overrides ?? {}).some((k) => !ids.includes(k)))
    )
      return reply.badRequest("Choose unique hotels and include only their overrides.");
    ids.sort();
    const actor = req.account!;
    const result = await db.$transaction(
      async (tx) => {
        // Lock in the same order for overlapping submissions. Only enqueue after every hotel passes.
        if (review)
          await tx.$queryRaw`SELECT id FROM "FleetHotel" WHERE id=ANY(${ids}::text[]) ORDER BY id FOR UPDATE`;
        const hotels = await gateways(tx, ids);
        if (hotels.length !== ids.length) return "Unknown hotel.";
        if (await tx.siteLicense.count({ where: { hotelId: { in: ids }, expires: { lte: new Date() } } }))
          return "Renew expired licenses first.";
        if (review) await expire(tx, ids);
        const busy = await tx.fleetTask.findFirst({ where: { slot: { in: ids }, expires: { gt: new Date() } } });
        if (busy) return busy.hotelId + " already has an active task.";
        const original =
          plan.action === "apply"
            ? []
            : await tx.fleetTask.findMany({
                where: { hotelId: { in: ids }, target: label(plan.source), kind: "routing", state: "completed" },
                select: { hotelId: true, payload: true, prior: true },
              });
        const rows: Row[] = [];
        const trial = plan.action === "apply" || plan.action === "restore";
        const id = review?.id ?? (trial ? randomUUID() : plan.source);
        if (!trial && id !== plan.source) return "Review the correct trial.";
        for (const h of hotels) {
          const bad = (why: string) => h.id + " · " + why;
          if (h.supportHeldAt || !h.enrolled || !h.received || Date.now() - h.received.getTime() > 180000)
            return bad("Support suspended or hotel offline.");
          const report = routingReport.safeParse(h.routing);
          if (!report.success) return bad("Routing management unavailable.");
          const { base, settings: before, pending } = report.data;
          let rollback: Settings | undefined;
          let change: z.infer<typeof routingAction>["change"];
          if (plan.action === "apply") {
            const override = plan.overrides && Object.hasOwn(plan.overrides, h.id) ? plan.overrides[h.id] : {};
            change = { action: "apply", settings: routes.parse({ ...before, ...plan.shared, ...override }) };
          } else {
            const previous = original.find((row) => row.hotelId === h.id);
            const applied = routingAction.safeParse(previous?.payload);
            if (
              !applied.success ||
              applied.data.change.action !== "apply" ||
              !isDeepStrictEqual(applied.data.change.settings, before)
            )
              return bad("Trial missing or settings changed.");
            if (plan.action === "restore") {
              const old = routes.safeParse(previous?.prior);
              if (!old.success) return bad("Previous settings unavailable.");
              change = { action: "apply", settings: old.data };
            } else {
              if (pending?.rollout !== plan.source) return bad("This trial is no longer active.");
              if (plan.action === "revert") rollback = routes.safeParse(previous?.prior).data;
              change = { action: plan.action, changeId: pending.id };
            }
          }
          if (
            change.action === "apply" &&
            change.settings.dynamic &&
            !change.settings.dynamic.peers &&
            !isDeepStrictEqual(before.dynamic, change.settings.dynamic)
          )
            return bad("Bulk changes to dynamic routing require authenticated peers.");
          if (change.action === "apply" && isDeepStrictEqual(before, change.settings))
            return bad("No change. Remove this hotel.");
          const payload = { kind: "routing" as const, rollout: id, base, change };
          const reason = refusal(report.data, payload);
          if (reason) return bad(reason);
          rows.push({ hotelId: h.id, name: h.name, before, rollback, payload });
        }
        const until = review?.until ?? Date.now() + 60000;
        const digest = createHmac("sha256", reviewKey)
          .update(JSON.stringify([actor.id, until, plan, rows, hotels.map((h) => h.accessRevision)]))
          .digest("hex");
        if (!review) return { review: { id, digest, until }, rows };
        if (digest !== review.digest || until <= Date.now() || until > Date.now() + 60000)
          return "Preview changed or expired. Review again.";
        const target = trial ? label(id) : (plan.action === "confirm" ? "Confirm " : "Revert ") + id;
        if (
          await tx.fleetTask.count({
            where: { kind: "routing", target, ...(!trial && { hotelId: { in: ids }, state: "completed" }) },
          })
        )
          return "Already submitted.";
        await tx.fleetTask.createMany({
          data: rows.map(({ hotelId, payload, before }) => ({
            id: randomUUID(),
            hotelId,
            slot: hotelId,
            kind: "routing",
            target,
            actorId: actor.id,
            actor: actor.username,
            prior: before,
            payload,
            state: "queued",
            expires: new Date(Date.now() + 90000),
          })),
        });
        return { id, queued: rows.length };
      },
      { timeout: 12000 },
    );
    if (typeof result === "string") return reply.conflict(result);
    return reply.code(review ? 202 : 200).send(result);
  });
}
