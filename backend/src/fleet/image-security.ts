import type { Prisma, FleetPatch } from "@prisma/client";
import { z } from "zod";
import { hotelId } from "./access.js";
import { Conflict } from "./equipment.js";
import { digest, images, type Evidence } from "./image-report.js";

type Tx = Prisma.TransactionClient;
type Image = Evidence[number];
const hour = 3600000;
const freshness = 180000;
const profiles = (row: Image) => row.names.filter(n => n.startsWith("profile · ")).sort();
const slot = (site: string, image: string) => site + "/" + image;

function expires(row: Image, now: number) {
  if (!row.scanned || !row.database || !row.counts ||
      row.database > row.scanned + 300 || row.scanned * 1000 > now + 30000) return 0;
  return Math.min(row.scanned * 1000 + 24 * hour, row.database * 1000 + 72 * hour);
}
function blocked(row: Image) {
  return row.unsupported || row.state === "review" || row.findings.length > 0 ||
    !!(row.counts?.HIGH || row.counts?.CRITICAL || row.counts?.UNKNOWN);
}
function clean(row: Image, now: number) {
  return row.state === "clear" && !blocked(row) && expires(row, now) > now;
}

export function summarize(rows: Evidence, now: number) {
  const sum = (k: "CRITICAL"|"HIGH"|"UNKNOWN") => rows.reduce((n,r) => n + (r.counts?.[k] ?? 0), 0);
  return {
    total: rows.length, blocked: rows.filter(blocked).length,
    clear: rows.filter(r => clean(r, now)).length,
    critical: sum("CRITICAL"), high: sum("HIGH"), unknown: sum("UNKNOWN"),
    // Never let a previously passing aggregate outlive its earliest passing scan.
    validUntil: new Date(Math.min(now + freshness, ...rows.filter(r => clean(r,now)).map(r => expires(r,now)))),
  };
}

export const patch = z.strictObject({
  kind: z.literal("patch"), site: hotelId, source: digest, replacement: digest,
  starts: z.iso.datetime(), minutes: z.number().int().min(15).max(480),
});
type Patch = z.infer<typeof patch>;
const end = (change: Patch) => new Date(Date.parse(change.starts) + change.minutes * 60000);
export async function patchPlan(tx: Tx, change: Patch, now: Date) {
  if (Date.parse(change.starts) <= +now || Date.parse(change.starts) > +now + 90*24*hour)
    throw new Conflict("Choose a future start within 90 days.");
  await tx.$queryRaw`SELECT id FROM "FleetHotel" WHERE id=${change.site} FOR UPDATE`;
  const h = await tx.fleetHotel.findUnique({
    where: { id: change.site }, select: {
      accessRevision:true, keyHash:true, healthSimulated:true, supportHeldAt:true, name:true,
      imageSnapshot:true, patches:{where:{state:"open"}, select:{source:true, replacement:true}},
    },
  });
  const snapshot = h?.imageSnapshot;
  if (!h?.keyHash || h.healthSimulated || h.supportHeldAt || !snapshot ||
      h.accessRevision !== snapshot.access || +now - +snapshot.reported >= freshness || snapshot.validUntil <= now)
    throw new Conflict("Refresh live image evidence for an active hotel first.");
  if (h.patches.length >= 8 || h.patches.some(p => p.source === change.source ||
      p.replacement === change.source || p.source === change.replacement))
    throw new Conflict("Check conflicting patches or the eight open windows per hotel limit.");
  const rows = images.parse(snapshot.evidence);
  const source = rows.find(r => r.image === change.source);
  const replacement = rows.find(r => r.image === change.replacement);
  if (!source || !blocked(source) || !replacement || !clean(replacement,+now) ||
      !replacement.names.some(n => n.startsWith("template · ")))
    throw new Conflict("Select an affected image and a different, approved template with a current passing scan.");
  // Freeze the human-visible scope, identities and findings. Repeated scans of
  // identical evidence do not invalidate a review just because time advanced.
  return {
    before: {
      access: h.accessRevision, profiles: profiles(source), counts: source.counts,
      unsupported: source.unsupported, findings: source.findings,
      text: [h.name, ...source.names.slice().sort(), source.image, ...source.findings].join(" · "),
    },
    after: {
      text: [...replacement.names.slice().sort(), replacement.image, change.starts + " – " +
        end(change).toISOString(), "Site team installs locally"].join(" · "),
    },
  };
}
export async function schedule(tx: Tx, id: string, change: Patch, before: {access:number;profiles:string[]}) {
  await tx.fleetPatch.create({ data: {
    id, hotelId: change.site, source: change.source, replacement: change.replacement,
    starts: new Date(change.starts), ends: end(change), slot: slot(change.site,change.source),
    state: "open", access: before.access, profiles: before.profiles,
  }});
}

export async function closePatch(tx: Tx, job: FleetPatch, state: "cancelled"|"verified"|"invalidated",
                                now: Date, username = "system", note?: string) {
  const changed = await tx.fleetPatch.updateMany({
    where:{ id:job.id, state:"open" }, data:{state, finished:now, slot:null},
  });
  if (!changed.count) throw new Conflict("Patch already closed.");
  await tx.auditEvent.create({ data:{
    username, method:"REVIEW", route:"/fleet/admin/patch/" + state, status:200,
    target:JSON.stringify({ id:job.id, target:job.hotelId, note }),
  }});
}

// Called under the same hotel row lock as the authenticated inventory write.
export async function recordImages(tx: Tx, hotelId: string, access: number, simulated: boolean,
                                   input: Evidence|null|undefined, captured: Date, now: Date) {
  const evidence = simulated ? undefined : input;
  if (evidence) {
    const data = { ...summarize(evidence,+now), access, evidence, reported:captured };
    await tx.fleetImageSnapshot.upsert({ where:{hotelId}, create:{hotelId,...data}, update:data });
  } else if (input === null && !simulated) {
    // A temporary scanner failure cannot erase the last known risk or
    // authorize a change against an old replacement.
    await tx.fleetImageSnapshot.updateMany({where:{hotelId,access},data:{validUntil:now}});
  } else {
    await tx.fleetImageSnapshot.deleteMany({where:{hotelId}});
  }
  const windows = [];
  const jobs = await tx.fleetPatch.findMany({where:{hotelId,state:"open"}, orderBy:{starts:"asc"}});
  for (const job of jobs) {
    if (job.access !== access) {
      await closePatch(tx,job,"invalidated",now);
      continue;
    }
    if (!evidence) continue;
    const next = evidence.find(r => r.image === job.replacement);
    // Disappearance, uninstall, or a pre-window scan alone cannot close a job.
    if (captured >= job.starts && now >= job.starts && next && clean(next,+now) &&
        next.scanned! * 1000 >= +job.starts && next.scanned! * 1000 <= +captured &&
        !evidence.some(r => r.image === job.source) &&
        job.profiles.every(name => next.names.includes(name))) {
      await closePatch(tx,job,"verified",now);
    } else {
      const {id,source,replacement,starts,ends} = job;
      windows.push({id,source,replacement,starts,ends});
    }
  }
  return windows.length ? Buffer.from(JSON.stringify(windows)).toString("base64url") : undefined;
}

export const filters = z.strictObject({
  q: z.string().trim().max(100).default(""),
  state: z.enum(["all","attention","clear","unknown","scheduled","due","overdue","history"]).default("all"),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
const size = 15;

export async function imageReport(tx:Tx, query:z.infer<typeof filters>, now:number) {
  // Only scalar summaries are read across the fleet. Fetch findings and names
  // for the current page, never room inventories or archived uploads.
  const matched = query.q ? await tx.$queryRaw<{id:string}[]>`
    SELECT h.id FROM "FleetHotel" h LEFT JOIN "FleetImageSnapshot" s ON s."hotelId"=h.id
    WHERE strpos(lower(concat_ws(' ',h.id,h.name,h.region,h.brand)),lower(${query.q})) > 0
       OR (h."keyHash" IS NOT NULL AND h."accessRevision" = s.access AND
           strpos(lower(s.evidence::text),lower(${query.q})) > 0)` : undefined;
  const hotels = await tx.fleetHotel.findMany({
    where: matched ? {id:{in:matched.map(r=>r.id)}} : {},
    orderBy:[{name:"asc"},{id:"asc"}],
    select:{id:true,name:true,region:true,brand:true,keyHash:true,healthSimulated:true,supportHeldAt:true,
      accessRevision:true,imageSnapshot:{select:{access:true,reported:true,total:true,clear:true,critical:true,
        high:true,unknown:true,blocked:true,validUntil:true}},
      patches:{where:{state:"open"}, select:{access:true, starts:true, ends:true}},
      _count:{select:{patches:true}}},
  });
  const totals = {hotels:hotels.length, clear:0, attention:0, unknown:0, images:0, passing:0,
    critical:0, high:0, unclassified:0, scheduled:0, due:0, overdue:0};
  const rows = hotels.flatMap(h => {
    const scan = h.keyHash && !h.healthSimulated && h.accessRevision === h.imageSnapshot?.access ?
      h.imageSnapshot : null;
    const live = !!scan?.total && now - +scan.reported < freshness && now < +scan.validUntil;
    const state = !live ? "unknown" : scan.clear === scan.total ? "clear" : "attention";
    totals[state]++;
    if (live) {
      totals.images += scan.total;
      totals.passing += scan.clear;
      totals.critical += scan.critical;
      totals.high += scan.high;
      totals.unclassified += scan.unknown;
    }
    const phases = h.patches.map(p => p.access !== h.accessRevision || !h.keyHash ? "invalidated" :
      now >= +p.ends ? "overdue" : now >= +p.starts ? "due" : "scheduled");
    for (const phase of phases) if (phase !== "invalidated") totals[phase]++;
    if (query.state !== "all" && query.state !== state &&
        !(query.state === "history" && h._count.patches) && !phases.some(p=>p===query.state)) return [];
    const priority = phases.includes("overdue") ? 0 : phases.includes("due") ? 1 :
      scan?.critical ? 2 : state==="attention" ? 3 : state==="unknown" ? 4 : 5;
    return [{id:h.id,name:h.name,region:h.region,brand:h.brand,state,priority,
      access:h.accessRevision,enabled:!!h.keyHash,held:!!h.supportHeldAt,
      score:live ? Math.floor(100*scan.clear/scan.total) : null,scan}];
  }).sort((a,b)=>a.priority-b.priority);
  const page = rows.slice((query.page-1)*size,query.page*size);
  const ids = page.map(h=>h.id);
  const details = await tx.fleetImageSnapshot.findMany({where:{hotelId:{in:ids}},select:{hotelId:true,evidence:true}});
  const orders = await tx.fleetHotel.findMany({where:{id:{in:ids}},select:{
    id:true,patches:{orderBy:[{finished:{sort:"desc",nulls:"first"}},{starts:"desc"}],take:16},
  }});
  return {totals,size,total:rows.length,rows:page.map(h=>({
    ...h,
    images:h.scan ? images.parse(details.find(d=>d.hotelId===h.id)?.evidence).map(r=>({
      ...r, blocked:blocked(r), passing:h.score!==null && clean(r,now),
    })) : [],
    patches:(orders.find(d=>d.id===h.id)?.patches ?? []).map(p=>({
      id:p.id,source:p.source,replacement:p.replacement,starts:p.starts,ends:p.ends,finished:p.finished,
      state:p.state !== "open" ? p.state : p.access !== h.access || !h.enabled ? "invalidated" :
        now >= +p.ends ? "overdue" : now >= +p.starts ? "due" : "scheduled",
    })),
  }))};
}
