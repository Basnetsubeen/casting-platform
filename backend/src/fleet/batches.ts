import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { hotelId } from "./report.js";
import type { Configuration } from "./commands.js";
import { changes, nextMark, resolveLineup, sameRoom, type Mark, type Release } from "./editions.js";
import { expire } from "./tasks.js";

const request = z
  .object({
    title: z.string().trim().min(1).max(90),
    changes,
    targets: z
      .array(
        z.object({ id: hotelId, rooms: z.array(z.string().min(1).max(128)).min(1).max(5000).nullable() }).strict(),
      )
      .min(1)
      .max(250),
  })
  .strict();
const confirm = z.object({ confirmed: z.literal(true) }).strict();
type Hotel = {
  previous?: Mark[];
  id: string;
  name: string;
  rooms: Mark[];
  channels: Release["channels"];
  restore: string | null;
};
type Plan = { changes: Release["changes"]; hotels: Hotel[] };
type Account = { username: string; id: string };
class Conflict extends Error {}
const fields = { id: true, title: true, actor: true, created: true, submitted: true, rollbackOf: true } as const;
const idOf = (req: FastifyRequest) => (req.params as { id: string }).id;

async function catalog(tx: Prisma.TransactionClient, ids: string[], lock = false) {
  if (!ids.length || new Set(ids).size !== ids.length) throw new Conflict("Choose distinct hotels.");
  // Fetch only the configuration portion of each report, never full device inventory.
  const data = await tx.$queryRaw<
    { id: string; name: string; received: Date | null; config: Configuration | null }[]
  >`
   SELECT id,name,received, inventory->'configuration' AS config FROM "FleetHotel"
   WHERE id IN (${Prisma.join(ids)}) AND "keyHash" IS NOT NULL ORDER BY id ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`;
  const byId = new Map(data.map((h) => [h.id, h]));
  return (id: string) => {
    const h = byId.get(id);
    if (!h?.received || Date.now() - h.received.getTime() > 180000 || !h.config?.publishing)
      throw new Conflict(id + " is offline or has not enabled bulk publishing.");
    return { id, name: h.name, rooms: h.config.publishing, channels: h.config.channels };
  };
}
function resolve(
  h: ReturnType<Awaited<ReturnType<typeof catalog>>>,
  rooms: string[] | null,
  patch: Plan["changes"],
  restore: string | null,
): Hotel {
  const selected = new Set(rooms);
  const matched = h.rooms
    .filter((r) => !rooms || selected.has(r.number))
    .sort((a, b) => a.number.localeCompare(b.number));
  if (!matched.length || (rooms && rooms.length !== matched.length))
    throw new Conflict(h.name + " has missing, inactive or repeated rooms.");
  try {
    return {
      id: h.id,
      name: h.name,
      rooms: matched,
      channels: restore ? [] : resolveLineup(patch.lineup, h.channels),
      restore,
    };
  } catch (e) {
    throw new Conflict(h.name + " · " + (e as Error).message);
  }
}
async function preview(db: PrismaClient, actor: Account, title: string, plan: Plan, rollbackOf: string | null) {
  if (plan.hotels.reduce((n, h) => n + h.rooms.length, 0) > 50000)
    throw new Conflict("Select up to 50,000 rooms per publication.");
  // Only unsubmitted plans expire. Retain all publications and the associated audit events.
  await db.fleetBatch.deleteMany({ where: { submitted: null, created: { lt: new Date(Date.now() - 600000) } } });
  return db.fleetBatch.create({
    data: { id: randomUUID(), title, actor: actor.username, actorId: actor.id, plan, rollbackOf },
    select: { ...fields, plan: true },
  });
}
const planOf = (value: Prisma.JsonValue) => value as unknown as Plan;
async function jobs(db: PrismaClient, batchId: string) {
  const late = await db.fleetTask.findMany({
    where: { batchId, slot: { not: null }, expires: { lte: new Date() } },
    select: { hotelId: true },
  });
  for (const task of late) await expire(db, task.hotelId);
  return db.fleetTask.findMany({
    where: { batchId },
    orderBy: { hotelId: "asc" },
    select: {
      id: true,
      hotelId: true,
      state: true,
      outcome: true,
      claimed: true,
      finished: true,
    },
  });
}

export function registerBatches(
  app: FastifyInstance,
  db: PrismaClient,
  admin: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
) {
  const root = "/api/fleet/hotels/bulk";
  const access = { preHandler: admin };
  const safe = async (reply: FastifyReply, run: () => Promise<unknown>) => {
    try {
      return await run();
    } catch (e) {
      if (e instanceof Conflict) return reply.conflict(e.message);
      if (e instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(e.code))
        return reply.conflict("A hotel is busy. Refresh before retrying.");
      throw e;
    }
  };
  app.post(root + "/preview", { ...access, bodyLimit: 8 * 1024 * 1024 }, async (req, reply) =>
    safe(reply, async () => {
      const parsed = request.safeParse(req.body);
      if (!parsed.success) return reply.badRequest(parsed.error.issues[0].message);
      const { targets, title, changes } = parsed.data;
      const find = await catalog(
        db,
        targets.map((t) => t.id),
      );
      const hotels = targets.map((t) => resolve(find(t.id), t.rooms, changes, null));
      return preview(db, req.account!, title, { changes, hotels }, null);
    }),
  );

  app.get(root + "/history", access, async (req, reply) => {
    const page = z.coerce
      .number()
      .int()
      .positive()
      .max(100000)
      .safeParse((req.query as { page?: string }).page ?? 1);
    if (!page.success) return reply.badRequest("Invalid page.");
    const where = { submitted: { not: null } };
    const rows = await db.fleetBatch.findMany({
      where,
      orderBy: [{ submitted: "desc" }, { id: "desc" }],
      skip: (page.data - 1) * 25,
      take: 26,
      select: fields,
    });
    return { rows: rows.slice(0, 25), more: rows.length > 25 };
  });
  // Poll only per-hotel outcomes, not the entire immutable room manifest.
  app.get(root + "/history/:id/results", access, async (req, reply) => {
    const id = idOf(req);
    const batch = await db.fleetBatch.findUnique({ where: { id }, select: { submitted: true } });
    if (!batch?.submitted) return reply.notFound("Unknown publication.");
    return { id, tasks: await jobs(db, id) };
  });
  app.get(root + "/history/:id", access, async (req, reply) => {
    const batch = await db.fleetBatch.findUnique({ where: { id: idOf(req) }, select: { ...fields, plan: true } });
    if (!batch?.submitted) return reply.notFound("Unknown publication.");
    return { ...batch, tasks: await jobs(db, batch.id) };
  });

  app.post(root + "/rollback/:id", access, async (req, reply) =>
    safe(reply, async () => {
      const subset = z
        .object({ hotels: z.array(hotelId).min(1).max(250) })
        .strict()
        .safeParse(req.body);
      if (!subset.success) return reply.badRequest("Select successful hotel deployments.");
      const batch = await db.fleetBatch.findUnique({ where: { id: idOf(req) } });
      if (!batch?.submitted || batch.rollbackOf) return reply.conflict("Choose a published batch.");
      const original = planOf(batch.plan);
      const completed = new Map(
        (await jobs(db, batch.id)).filter((t) => t.state === "completed").map((t) => [t.hotelId, t.id]),
      );
      const find = await catalog(db, subset.data.hotels);
      const hotels = subset.data.hotels.map((id) => {
        const old = original.hotels.find((h) => h.id === id),
          restore = completed.get(id);
        if (!restore || !old) throw new Conflict("Only successful targets can be restored.");
        const h = resolve(
          find(id),
          old.rooms.map((r) => r.number),
          original.changes,
          restore,
        );
        if (h.rooms.some((r, i) => !sameRoom(r, nextMark(old.rooms[i], original.changes, restore))))
          throw new Conflict(h.name + " has changed since publishing. Refresh or exclude it.");
        return { ...h, previous: old.rooms };
      });
      return preview(
        db,
        req.account!,
        "Restore · " + batch.title,
        { changes: original.changes, hotels },
        batch.id,
      );
    }),
  );

  // Only the creator can submit an immutable server preview, once, within ten minutes.
  app.post(root + "/submit/:id", access, async (req, reply) =>
    safe(reply, async () => {
      if (!confirm.safeParse(req.body).success) return reply.badRequest("Confirmation required.");
      const actor = req.account!,
        id = idOf(req);
      await db.$transaction(
        async (tx) => {
          const fresh = await tx.fleetBatch.updateMany({
            where: { id, actorId: actor.id, submitted: null, created: { gt: new Date(Date.now() - 600000) } },
            data: { submitted: new Date() },
          });
          if (!fresh.count)
            throw new Conflict("Preview expired, already submitted or owned by another administrator.");
          const batch = await tx.fleetBatch.findUniqueOrThrow({ where: { id } });
          const plan = planOf(batch.plan);
          const ids = plan.hotels.map((h) => h.id);
          const find = await catalog(tx, ids, true);
          const busy = await tx.fleetTask.findMany({
            where: { slot: { in: ids } },
            select: { hotelId: true, expires: true },
          });
          for (const t of busy) {
            if (t.expires > new Date()) throw new Conflict(t.hotelId + " already has an action in progress.");
            await expire(tx, t.hotelId);
          }
          const kind = batch.rollbackOf ? "rollback" : "publish";
          const data = plan.hotels.map((h) => {
            const current = resolve(
              find(h.id),
              h.rooms.map((r) => r.number),
              plan.changes,
              h.restore,
            );
            if (!isDeepStrictEqual(h, { ...current, ...(h.previous ? { previous: h.previous } : {}) }))
              throw new Conflict(h.name + " has changed. Create a new preview.");
            const payload: Release = {
              kind,
              batchId: id,
              rooms: h.rooms,
              channels: h.channels,
              changes: plan.changes,
              restore: h.restore,
            };
            return {
              id: randomUUID(),
              batchId: id,
              hotelId: h.id,
              actor: actor.username,
              actorId: actor.id,
              kind,
              target: batch.title + " · " + h.rooms.length + " rooms",
              payload,
              slot: h.id,
              state: "queued",
              expires: new Date(Date.now() + 90000),
            };
          });
          await tx.fleetTask.createMany({ data });
        },
        { timeout: 25000 },
      );
      return reply.code(202).send({ id });
    }),
  );
}
