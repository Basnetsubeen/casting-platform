import { artIds, decodeImage, imageBody, projectWireless, type Transition } from "./wireless.js";
import { randomUUID } from "node:crypto";
import { gzip } from "node:zlib";
import { isDeepStrictEqual, promisify } from "node:util";
import { Prisma, type FleetBatch, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { hotelId } from "./report.js";
import type { Configuration } from "./commands.js";
import { changes, nextMark, resolveLineup, sameRoom, type Mark, type Release } from "./editions.js";
import { screenChecks } from "./displays.js";
import { expireMany } from "./tasks.js";

const compress = promisify(gzip);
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
const submission = confirm.extend({ first: z.array(hotelId).min(1).max(250).optional() }).strict();
type Hotel = {
  previous?: Mark[];
  wifi?: Transition;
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

async function catalog(tx: Prisma.TransactionClient, ids: string[], lock = false, wifi = false) {
  if (!ids.length || new Set(ids).size !== ids.length) throw new Conflict("Choose distinct hotels.");
  // Fetch only the configuration portion of each report, never full device inventory.
  // Bound transient JSON decoding and acquire all row locks in the same order.
  const ordered = ids.slice().sort();
  const byId = new Map<
    string,
    { id: string; name: string; received: Date | null; supportHeldAt: Date | null; config: Configuration | null }
  >();
  for (let i = 0; i < ordered.length; i += 25) {
    const data = await tx.$queryRaw<
      { id: string; name: string; received: Date | null; supportHeldAt: Date | null; config: Configuration | null }[]
    >`
   WITH sites AS (
     SELECT id,name,received,"supportHeldAt",inventory FROM "FleetHotel"
     WHERE id IN (${Prisma.join(ordered.slice(i, i + 25))}) AND "keyHash" IS NOT NULL ORDER BY id COLLATE "C" ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}
   )
   SELECT id,name,received,"supportHeldAt", ${wifi ? Prisma.sql`jsonb_build_object('wifi', inventory->'configuration'->'wifi')` : Prisma.sql`(inventory->'configuration') - 'wifi'`} AS config FROM sites`;
    for (const hotel of data) byId.set(hotel.id, hotel);
  }
  return (id: string) => {
    const h = byId.get(id);
    if (h?.supportHeldAt) throw new Conflict(id + " has a security hold. Check Fleet Security.");
    if (!h?.received || Date.now() - h.received.getTime() > 180000 || !(wifi ? h.config?.wifi : h.config?.publishing))
      throw new Conflict(id + " is offline or has not enabled bulk publishing.");
    return { id, name: h.name, rooms: h.config?.publishing ?? [], channels: h.config?.channels ?? [], wifi: h.config?.wifi };
  };
}
function resolve(
  h: ReturnType<Awaited<ReturnType<typeof catalog>>>,
  rooms: string[] | null,
  patch: Plan["changes"],
  restore: string | null,
  prior?: Transition,
): Hotel {
  if (patch.wifi) {
    if (rooms !== null || !h.wifi) throw new Conflict("Wi-Fi requires whole hotels.");
    if (restore && (!prior || !isDeepStrictEqual(h.wifi, prior.after)))
      throw new Conflict(h.name + " has newer Wi-Fi settings. Exclude it or create a new publication.");
    try {
      const after = prior ? { ...prior.before, revision: h.wifi.revision + 1 }
        : projectWireless(h.id, h.wifi, patch.wifi);
      return {id:h.id, name:h.name, rooms:[], channels:[], restore, wifi: {before: h.wifi, after}};
    } catch (error) {
      throw new Conflict(h.name + " · " + (error as Error).message);
    }
  }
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
  // Send the manifest once as a parameter, avoiding a second copy through the ORM.
  const [batch] = await db.$queryRaw<
    { id: string; title: string; actor: string; created: Date; submitted: null; rollbackOf: string | null }[]
  >`
    INSERT INTO "FleetBatch" (id,title,actor,"actorId",plan,"rollbackOf",wifi)
    VALUES (${randomUUID()},${title},${actor.username},${actor.id},${JSON.stringify(plan)}::jsonb,${rollbackOf},${!!plan.changes.wifi})
    RETURNING id,title,actor,created,submitted,"rollbackOf"`;
  return { ...batch, plan };
}
const planOf = (value: Prisma.JsonValue) => value as unknown as Plan;
async function jobs(db: PrismaClient, batchId: string) {
  const late = await db.fleetTask.findMany({
    where: { batchId, slot: { not: null }, expires: { lte: new Date() } },
    select: { hotelId: true },
  });
  await expireMany(
    db,
    late.map((t) => t.hotelId),
  );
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

// Send the reviewed changes to some or all of a publication's hotels, rechecking each one first.
async function send(tx: Prisma.TransactionClient, batch: FleetBatch, ids: string[], actor: Account) {
  const plan = planOf(batch.plan);
  const find = await catalog(tx, ids, true, !!plan.changes.wifi);
  if(!batch.rollbackOf){
    const expired=await tx.siteLicense.findFirst({where:{hotelId:{in:ids},expires:{lte:new Date()}}});
    if(expired) throw new Conflict(expired.hotelId+" has an expired license. Renew in Site access.");
  }
  const busy = await tx.fleetTask.findMany({
    where: { slot: { in: ids } },
    select: { hotelId: true, expires: true },
  });
  for (const t of busy) {
    if (t.expires > new Date()) throw new Conflict(t.hotelId + " already has an action in progress.");
  }
  await expireMany(
    tx,
    busy.map((t) => t.hotelId),
  );
  const kind = batch.rollbackOf ? "rollback" : "publish";
  for (const h of plan.hotels) {
    if (!ids.includes(h.id)) continue;
    const current = resolve(
      find(h.id),
      h.wifi ? null : h.rooms.map((r) => r.number),
      plan.changes,
      h.restore,
      h.restore && h.wifi ? {before: h.wifi.after, after: h.wifi.before} : undefined,
    );
    if (
      current.name !== h.name || !isDeepStrictEqual(current.wifi, h.wifi) ||
      current.rooms.some((r, i) => !sameRoom(r, h.rooms[i])) ||
      !isDeepStrictEqual(current.channels, h.channels)
    )
      throw new Conflict(h.name + " has changed. Create a new preview.");
  }
  // Fan out the exact reviewed JSON inside PostgreSQL. Never round-trip all room
  // marks again through createMany while holding every target's row lock.
  const written = await tx.$executeRaw`
    WITH source AS MATERIALIZED (
      SELECT plan->'hotels' AS hotels,plan->'changes' AS changes
      FROM "FleetBatch" WHERE id=${batch.id}
    )
    INSERT INTO "FleetTask" (id,"batchId","hotelId",actor,"actorId",kind,target,payload,slot,state,expires)
    SELECT gen_random_uuid()::text,${batch.id},h->>'id',${actor.username},${actor.id},${kind},
      ${batch.title}::text || CASE WHEN h ? 'wifi' THEN ' · Guest Wi-Fi' ELSE ' · ' || jsonb_array_length(h->'rooms') || ' rooms' END,
      jsonb_build_object('kind',${kind}::text,'batchId',${batch.id}::text,'rooms',h->'rooms',
        'channels',h->'channels','changes',changes,'restore',h->'restore') ||
        CASE WHEN h ? 'wifi' THEN jsonb_build_object('wifi',h->'wifi') ELSE '{}'::jsonb END,
      h->>'id','queued',${new Date(Date.now() + 90000)}
    FROM source CROSS JOIN LATERAL jsonb_array_elements(hotels) AS entries(h)
    WHERE h->>'id' IN (${Prisma.join(ids)})`;
  if (written !== ids.length) throw new Conflict("Incomplete publication. Preview again.");
}

const soak = 10 * 60000;
// Why the remaining hotels must wait. Null: ready to send. Undefined: none are waiting.
async function holdOf(
  db: Prisma.TransactionClient,
  batch: Pick<FleetBatch, "id" | "submitted" | "baseline">,
  lock = false,
): Promise<string | null | undefined> {
  if (!batch.baseline) return undefined;
  if (await db.fleetBatch.count({ where: { rollbackOf: batch.id, submitted: { not: null } } }))
    return "This publication was rolled back. Create a new one for the other hotels.";
  const before = batch.baseline as Record<string, number>;
  const ids = Object.keys(before);
  const tasks = await db.fleetTask.findMany({
    where: { batchId: batch.id },
    select: { hotelId: true, state: true, finished: true },
  });
  const hotels = await db.fleetHotel.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, received: true, healthScore: true },
  });
  const incidents = await db.fleetIncident.findMany({
    where: { hotelId: { in: ids }, closed: null, opened: { gte: batch.submitted! } },
    select: { hotelId: true },
  });
  let settled = 0;
  for (const id of ids) {
    const task = tasks.find((t) => t.hotelId === id),
      hotel = hotels.find((h) => h.id === id),
      name = hotel?.name ?? id;
    if (task && ["queued", "claimed"].includes(task.state)) return name + " has not confirmed the change yet.";
    if (task?.state !== "completed" || !task.finished) return name + " did not apply the change.";
    if (!hotel?.received || Date.now() - hotel.received.getTime() > 180000) return name + " has stopped reporting.";
    if (hotel.healthScore === null) return name + " has no health reading.";
    if (before[id] - hotel.healthScore > 5)
      return name + "'s health fell from " + before[id] + " to " + hotel.healthScore + ".";
    if (incidents.some((i) => i.hotelId === id)) return name + " has an open incident.";
    settled = Math.max(settled, task.finished.getTime());
  }
  const [meta] = await db.$queryRaw<{ landing: boolean }[]>`
    SELECT plan->'changes' ? 'landing' AS landing FROM "FleetBatch" WHERE id=${batch.id}`;
  if (meta?.landing) {
    const checks = await screenChecks(db, batch.id, ids.sort(), lock);
    if (checks.length !== ids.length) return "Waiting for the pilot screen reports.";
    const site = checks.find(s => !s.rooms || s.ready !== s.rooms);
    if (site) {
      const first = site.blocked[0];
      return site.name + " · " + site.ready + " of " + site.rooms + " rooms confirmed." +
        (first ? " Room " + first.room + " · " + first.reason + ". Check TV delivery below." : "");
    }
  }
  const left = Math.ceil((settled + soak - Date.now()) / 60000);
  return left > 0 ? "Watching the first hotels for " + left + (left === 1 ? " more minute." : " more minutes.") : null;
}

export function registerBatches(
  app: FastifyInstance,
  db: PrismaClient,
  admin: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
) {
  const root = "/api/fleet/hotels/bulk";
  const access = { preHandler: admin };
  const manifest = {
    ...access,
    onSend: async (req: FastifyRequest, reply: FastifyReply, payload: unknown) => {
      if (typeof payload !== "string" || payload.length < 65536 || reply.statusCode !== 200) return payload;
      reply.header("Vary", "Accept-Encoding");
      // Only opt in for an explicit unqualified gzip offer. Preserve identity responses.
      if (!req.headers["accept-encoding"]?.split(",").some((s) => s.trim().toLowerCase() === "gzip"))
        return payload;
      const zipped = await compress(payload, { level: 1 });
      reply.header("Content-Encoding", "gzip");
      return zipped;
    },
  };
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
  app.post(root + "/art", { ...access, bodyLimit: 6 * 1024 * 1024 }, async (req, reply) => {
    const parsed = imageBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Choose a PNG, JPEG or WebP up to 4 MB.");
    let asset;
    try { asset = decodeImage(parsed.data); }
    catch { return reply.badRequest("Invalid or oversized Wi-Fi image."); }
    await db.portalAsset.upsert({ where:{id: asset.id}, create:asset, update:{} });
    return { id: asset.id };
  });
  app.get(root + "/art/:id", access, async (req, reply) => {
    if (!/^wf-[a-f0-9]{64}$/.test(idOf(req))) return reply.notFound("Artwork unavailable.");
    const asset = await db.portalAsset.findUnique({where:{ id:idOf(req) }});
    if (!asset) return reply.notFound("Artwork unavailable.");
    return reply.header("Cache-Control", "private, max-age=3600").type(asset.mime).send(asset.data);
  });
  app.post(root + "/preview", { ...manifest, bodyLimit: 8 * 1024 * 1024 }, async (req, reply) =>
    safe(reply, async () => {
      const parsed = request.safeParse(req.body);
      if (!parsed.success) return reply.badRequest(parsed.error.issues[0].message);
      const { targets, title, changes } = parsed.data;
      if (changes.wifi) {
        const ids = artIds(changes.wifi);
        if (ids.length && await db.portalAsset.count({where:{id:{in:ids}}}) !== ids.length)
          return reply.badRequest("Upload missing artwork before previewing.");
      }
      const find = await catalog(
        db,
        targets.map((t) => t.id), false, !!changes.wifi,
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
    const scope = (req.query as { scope?: string }).scope;
    if (scope && scope !== "wifi" && scope !== "rooms") return reply.badRequest("Invalid publication type.");
    // Filter before pagination. Old clients without a scope still see all releases.
    const where: Prisma.FleetBatchWhereInput = { submitted: { not: null } };
    if (scope) where.wifi = scope === "wifi";
    const rows = await db.fleetBatch.findMany({
      where,
      orderBy: [{ submitted: "desc" }, { id: "desc" }],
      skip: (page.data - 1) * 25,
      take: 26,
      select: fields,
    });
    return { rows: rows.slice(0, 25), more: rows.length > 25 };
  });
  app.get(root + "/history/:id/displays/:hotel", access, async (req, reply) => {
    const { hotel } = req.params as { hotel: string };
    const [result] = await screenChecks(db, idOf(req), [hotel]);
    if (!result) return reply.notFound("No completed landing page for this hotel.");
    return reply.header("Cache-Control", "no-store").send(result);
  });
  // Poll only per-hotel outcomes, not the entire immutable room manifest.
  app.get(root + "/history/:id/results", access, async (req, reply) => {
    const id = idOf(req);
    const batch = await db.fleetBatch.findUnique({ where: { id }, select: { id: true, submitted: true, baseline: true } });
    if (!batch?.submitted) return reply.notFound("Unknown publication.");
    const tasks = await jobs(db, id);
    return { id, submitted: batch.submitted, tasks, hold: await holdOf(db, batch) };
  });
  app.get(root + "/history/:id", manifest, async (req, reply) => {
    const batch = await db.fleetBatch.findUnique({ where: { id: idOf(req) }, select: { ...fields, plan: true, baseline: true } });
    if (!batch?.submitted) return reply.notFound("Unknown publication.");
    const tasks = await jobs(db, batch.id);
    return { ...batch, tasks, hold: await holdOf(db, batch) };
  });

  app.post(root + "/rollback/:id", manifest, async (req, reply) =>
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
      const find = await catalog(db, subset.data.hotels, false, !!original.changes.wifi);
      const hotels = subset.data.hotels.map((id) => {
        const old = original.hotels.find((h) => h.id === id),
          restore = completed.get(id);
        if (!restore || !old) throw new Conflict("Only successful targets can be restored.");
        const h = resolve(
          find(id),
          old.wifi ? null : old.rooms.map((r) => r.number),
          original.changes,
          restore, old.wifi,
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
      const parsed = submission.safeParse(req.body);
      if (!parsed.success) return reply.badRequest("Confirmation required.");
      const { first } = parsed.data;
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
          let ids = plan.hotels.map((h) => h.id);
          if (first) {
            if (batch.rollbackOf) throw new Conflict("Restore the selected hotels together.");
            if (new Set(first).size !== first.length || !first.every((h) => ids.includes(h)) || first.length === ids.length)
              throw new Conflict("Choose some of the hotels in this publication to go first.");
            const scores = await tx.fleetHotel.findMany({
              where: { id: { in: first } },
              select: { id: true, name: true, healthScore: true },
            });
            const blind = scores.find((h) => h.healthScore === null);
            if (blind) throw new Conflict(blind.name + " has no health reading, so it cannot go first.");
            await tx.fleetBatch.update({
              where: { id },
              data: { baseline: Object.fromEntries(scores.map((h) => [h.id, h.healthScore])) },
            });
            ids = first;
          }
          await send(tx, batch, ids, actor);
        },
        { timeout: 25000 },
      );
      return reply.code(202).send({ id });
    }),
  );

  // Any administrator can release the waiting hotels. The checks run again here, so a stale page cannot skip them.
  app.post(root + "/continue/:id", access, async (req, reply) =>
    safe(reply, async () => {
      if (!confirm.safeParse(req.body).success) return reply.badRequest("Confirmation required.");
      const id = idOf(req);
      await db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM "FleetBatch" WHERE id=${id} FOR UPDATE`;
          const batch = await tx.fleetBatch.findUnique({ where: { id } });
          const hold = batch && (await holdOf(tx, batch, true));
          if (!batch || hold === undefined) throw new Conflict("No hotels are waiting for this publication.");
          if (hold) throw new Conflict(hold);
          const first = Object.keys(batch.baseline as object);
          const rest = planOf(batch.plan).hotels.map((h) => h.id).filter((h) => !first.includes(h));
          await tx.fleetBatch.update({ where: { id }, data: { baseline: Prisma.DbNull } });
          await send(tx, batch, rest, req.account!);
        },
        { timeout: 25000 },
      );
      return reply.code(202).send({ id });
    }),
  );
}
