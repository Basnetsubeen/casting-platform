import { Prisma } from "@prisma/client";
import type { Configuration } from "./commands.js";
import type { Mark } from "./editions.js";

type Snapshot = {
  hotelId: string;
  name: string;
  received: Date | null;
  captured: Date | null;
  held: boolean;
  published: Mark[] | null;
  displays: Configuration["displays"] | null;
  targets: Mark[];
  taskId: string;
  defaults: boolean;
  restoring: boolean;
  previous: Mark[] | null;
};

export function assessDisplays(site: Snapshot, now = Date.now()) {
  const fresh = (at: Date | null) => at && now - at.getTime() <= 180000 && at.getTime() <= now + 30000;
  const issue = site.held ? "Hotel access suspended"
    : !fresh(site.received) || !fresh(site.captured) ? "Report out of date"
    : !site.displays || !site.published ? "Screen reporting unavailable" : null;
  const assigned = new Map(site.published?.map(row => [row.ref, row]));
  const screens = new Map(site.displays?.map(row => [row.ref, row]));
  const previous = new Map(site.previous?.map(row => [row.ref, row.landingId]));
  let ready = 0, confirmed = 0, total = 0;
  const blocked = [];
  for (const target of site.targets) {
    const current = assigned.get(target.ref), counts = screens.get(target.ref);
    const revision = target.revision + 1;
    const landing = site.restoring ? previous.get(target.ref) : site.defaults ? null : site.taskId;
    const reason = issue ?? (
      !current || current.number !== target.number ? "Room changed or inactive"
      : current.revision !== revision || current.landingId !== landing ? "Different revision"
      : !counts || counts.revision !== revision ? "Waiting for screen report"
      : !counts.total ? "No enrolled TV"
      : counts.resetting ? "Checkout reset pending"
      : counts.offline ? "TV offline"
      : counts.confirmed !== counts.total ? "Waiting for TV home" : null);
    if (counts) total += counts.total;
    const seen = !issue && current?.number === target.number && current.revision === revision &&
      current.landingId === landing && counts?.revision === revision ? counts.confirmed : 0;
    confirmed += seen;
    if (!reason) ready++;
    else blocked.push({ room: target.number, reason, seen, total: counts?.total ?? 0 });
  }
  return { hotelId: site.hotelId, name: site.name, received: site.received, ready, rooms: site.targets.length,
    confirmed, total, blocked };
}

// Read only delivery fields. The rollout check locks pilot reports until the next wave is queued.
export async function screenChecks(db: Prisma.TransactionClient, batch: string, ids: string[], lock = false) {
  const results = [];
  for (let i = 0; i < ids.length; i += 20) {
    const rows = await db.$queryRaw<Snapshot[]>`
      SELECT h.id AS "hotelId",h.name,h.received,h.captured,
        (h."keyHash" IS NULL OR h."supportHeldAt" IS NOT NULL) AS held,
        h.inventory->'configuration'->'publishing' AS published,
        h.inventory->'configuration'->'displays' AS displays,
        t.id AS "taskId",t.payload->'rooms' AS targets,
        (t.payload->'changes'->'landing' = 'null'::jsonb) AS defaults,
        (t.kind='rollback') AS restoring,original.payload->'rooms' AS previous
      FROM "FleetTask" t JOIN "FleetHotel" h ON h.id=t."hotelId"
      LEFT JOIN "FleetTask" original ON original.id=t.payload->>'restore' AND original."hotelId"=h.id
      WHERE t."batchId"=${batch} AND t.state='completed' AND t.payload->'changes' ? 'landing'
        AND h.id IN (${Prisma.join(ids.slice(i,i+20))})
      ORDER BY h.id COLLATE "C" ${lock ? Prisma.sql`FOR UPDATE OF h` : Prisma.empty}`;
    for (const row of rows) results.push(assessDisplays(row));
  }
  return results;
}
