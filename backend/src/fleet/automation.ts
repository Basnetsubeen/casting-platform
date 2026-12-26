import { hotelPlan,reportingService,reportLifetime,defaultSilence,overdue,simulationOnly,type HotelRules } from "./guest-policy.js";
import { notifyGuest,runGuestMail } from "./guest-mail.js";
import {problem,pruneHours} from "./history.js";
import { pruneUsage } from "./trends.js";
import {summary} from "./journeys.js";
import { openReleases } from "./releases.js";
import { deliver } from "./alert-rules.js";
import { enqueue,dispatch,mailReady } from "./notifications.js";
import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient, type FleetIncident, type FleetTask } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { repair, repairService } from "./commands.js";
import { serviceId } from "../alerts/signals.js";

type Tx = Prisma.TransactionClient;
const id = "predictions";
const percent = z.number().int().min(0).max(100);
export const policy = z.strictObject({
  email:z.enum(["off","urgent","all"]).default("off"), enabled:z.boolean(), threshold:percent, urgent:percent, delay:z.number().int().min(1).max(1440),
  cooldown:z.number().int().min(5).max(1440), limit:z.number().int().min(1).max(3),
  services:z.array(repairService).max(4).refine(a=>new Set(a).size===a.length),
}).refine(p=>p.urgent<=p.threshold);
const defaults = {email:"off",enabled:true,threshold:100,urgent:65,delay:10,cooldown:30,limit:1,services:[]};
const minute = 60000;
async function rules(tx:Tx) {
  const row = await tx.fleetPolicy.findUnique({where:{id}});
  return row ? {...row,settings:policy.parse(row.settings)} :
    {id,actor:"Default",actorId:"",version:0,settings:defaults as z.infer<typeof policy>};
}
type Rule = Awaited<ReturnType<typeof rules>>;
export async function record(tx:Tx, action:string, target:string, status=200, username="Fleet automation") {
  await tx.auditEvent.create({data:{username,method:"AUTO",route:"/fleet/automation/"+action,
    target:action+" · "+target,status}});
}
const label = (i:FleetIncident) => [i.hotelId,i.service,i.id].join(" · ");
const snapshot = z.object({at:z.number(), repair:z.boolean().optional(),
  predictions:z.array(z.object({id:serviceId,reason:z.string()}))});
const select = {id:true,keyHash:true,supportHeldAt:true,received:true,healthScore:true,healthReport:true,healthSimulated:true,
  serviceChecks:true,forecastKeys:true} as const;
type Hotel = Prisma.FleetHotelGetPayload<{select:typeof select}>;
function fresh(h:Hotel,now:number) {
  const r = snapshot.safeParse(h.healthReport);
  if (!r.success || !h.received || h.healthScore===null || !h.keyHash || now-h.received.getTime()>180000 ||
      r.data.at>now+10000 || now-r.data.at>150000) return;
  return r.data;
}

async function permitted(tx:Tx, rule:Rule, h:Hotel, i:FleetIncident, now:number) {
  if (h.supportHeldAt) return "Remote support suspended by security policy.";
  const s = repairService.safeParse(i.service);
  if (!s.success || !rule.settings.services.includes(s.data)) return "Alert only";
  if (!rule.settings.enabled || i.closed || i.ackAt || h.healthScore===null || h.healthScore>rule.settings.threshold ||
      !h.forecastKeys.includes(i.service) || i.simulated!==h.healthSimulated ||
      !h.serviceChecks.some(v=>v===i.service+":warning" || v===i.service+":down")) return "No active repair condition";
  if (!fresh(h,now)?.repair) return "Awaiting local permission";
  const actor = await tx.user.findUnique({where:{id:rule.actorId},select:{role:true,active:true}});
  return actor?.active && actor.role==="ADMINISTRATOR" ? null : "Administrator access revoked";
}

// Called under the same property row lock used to claim a manual action.
export async function validRepair(tx:Tx, job:FleetTask) {
  const p=repair.safeParse(job.payload);
  if (!p.success) return false;
  const rule=await rules(tx);
  const incident=await tx.fleetIncident.findUnique({where:{id:p.data.incident}});
  const h=await tx.fleetHotel.findUnique({where:{id:job.hotelId},select});
  return !!(h && incident && incident.hotelId===h.id && incident.taskId===job.id &&
    incident.service===p.data.service && p.data.simulated===h.healthSimulated && rule.version===p.data.version &&
    job.actorId===rule.actorId && !(await permitted(tx,rule,h,incident,Date.now())));
}

// Only the hotel heartbeat can open a guest alert. Automation ticks and
// duplicate heartbeats do not provide independent evidence.
type Reading = z.infer<typeof summary>;
type PathReading = Reading["paths"][number];
async function decline(tx: Tx, hotel: string, simulated: boolean, p: PathReading, when: number, settings:HotelRules) {
  const fixed = problem(p,settings);
  if (fixed || p.failed < settings.minimumFailures) return fixed;
  // Exclude the current (partial) hour, and never mix simulated evidence.
  const until = Math.floor(when / 3600000) * 3600000;
  const [baseline] = await tx.$queryRaw<{ total: number; failed: number }[]>`
    SELECT sum(confirmed+failed)::float8 AS total,sum(failed)::float8 AS failed
    FROM "JourneyHour" WHERE "hotelId"=${hotel} AND simulated=${simulated} AND service=${p.id}
      AND hour>=${new Date(until - 86400000)} AND hour<${new Date(until)}`;
  if (baseline.total >= settings.baselineMinimum && p.failed / (p.failed + p.confirmed) >= baseline.failed / baseline.total + settings.dropPoints/100)
    return "drop";
}
export async function guestDrops(tx: Tx, hotelId: string, prior: unknown, current: Reading, at: Date) {
  if (!current.paths.some((p) => p.failed || p.slow || (p.timedOut ?? 0))) return;
  const plan=await hotelPlan(tx,hotelId),settings=plan.settings;
  if(!settings.enabled)return;
  const prev = summary.safeParse(prior);
  if (
    !prev.success ||
    !!prev.data.simulated !== !!current.simulated ||
    current.at - prev.data.at < 30000 ||
    current.at - prev.data.at > 180000
  )
    return;
  for (const p of current.paths) {
    const issue = await decline(tx, hotelId, !!current.simulated, p, current.at,settings);
    const earlier = prev.data.paths.find((x) => x.id === p.id);
    if (
      !issue ||
      !earlier ||
      (await decline(tx, hotelId, !!current.simulated, earlier, prev.data.at,settings)) !== issue
    )
      continue;
    const service = "guest-" + p.id,
      slot = hotelId + ":" + service;
    if (await tx.fleetIncident.findUnique({ where: { slot } })) continue;
    const cfg = (await rules(tx)).settings;
    if (!cfg.enabled) return;
    const expired=p.timedOut ?? 0;
    const score = Math.round((100 * p.confirmed) / (p.confirmed + p.failed + (issue==="timeouts"?expired:0)));
    const reason =
      issue === "timeouts"
        ? expired + " timed out of " + (p.confirmed+p.failed+expired) +
          " journeys. " + (p.id==="launch" ? "App launch is optional. Check receiver reporting." :
          p.id==="cast" ? "Check discovery and room mapping." : p.id==="wifi" ? "Check gateway acceptance." :
          p.id==="room" ? "Check device readback." : "Check playback feedback and feed health.")
        : issue === "drop"
        ? "Confirmation down at least "+settings.dropPoints+" pp against the previous 24 hours (" + p.failed + " failures)"
        : issue === "failures"
          ? p.failed + " failed of " + (p.failed + p.confirmed) + " completed journeys"
          : p.slow + " slow of " + p.confirmed + " confirmations";
    const incident = await tx.fleetIncident.create({
      data: {
        hotelId,
        service,
        slot,
        score,
        reason,
        simulated: !!current.simulated,
        opened: at,
        status: issue==="timeouts" ? "Missing confirmations" : "Guest experience drop",
      },
    });
    await record(tx, "Alert opened", label(incident) + " · " + reason);
    await notifyGuest(tx,plan,incident,false,cfg.email,at);
  }
}

// Journey alerts are observational. Never schedule a service repair from
// aggregate guest behaviour. Only close on two fresh, sufficiently busy reads.
async function updateGuest(tx: Tx, h: Hotel, i: FleetIncident, rule: Rule, at: Date) {
  const parsed = summary.safeParse((h.healthReport as { journeys?: unknown } | null)?.journeys);
  const s =
    parsed.success &&
    h.received &&
    +at - +h.received <= 180000 &&
    +at - parsed.data.at <= 180000 &&
    parsed.data.at <= +at + 10000
      ? parsed.data
      : undefined;
  const p = s?.paths.find((p) => "guest-" + p.id === i.service);
  const changed = !h.keyHash || (s && !!s.simulated !== i.simulated);
  const plan=await hotelPlan(tx,h.id),settings=plan.settings;
  const issue = p && s && (await decline(tx, h.id, !!s.simulated, p, s.at,settings));
  const good =
    p && !issue && p.confirmed >= settings.minimumConfirmed && p.failed * 100 < (p.confirmed + p.failed)*settings.failurePercent && (p.timedOut ?? p.unconfirmed) === 0;
  const elapsed = good && s && i.goodAt ? s.at - +i.goodAt : null;
  const close = changed
    ? "Enrollment or source changed"
    : elapsed !== null && elapsed >= 30000 && elapsed <= 180000
      ? "Verified healthy"
      : null;
  const status =
    close ??
    (!p
      ? "Awaiting fresh checks"
      : issue
        ? issue==="timeouts" ? "Missing confirmations" : "Guest experience drop"
        : good
          ? "Confirming recovery"
          : "Awaiting more outcomes");
  const patch: Prisma.FleetIncidentUpdateInput = {};
  if (close) {
    patch.slot = null;
    patch.closed = at;
  } else {
    if (good && s && (elapsed === null || elapsed < 0 || elapsed > 180000)) patch.goodAt = new Date(s.at);
    if (!good && i.goodAt) patch.goodAt = null;
    if (
      issue &&
      p &&
      settings.enabled && rule.settings.enabled &&
      !i.ackAt &&
      !i.escalated &&
      (+at - +i.opened >= (settings.delay??rule.settings.delay) * minute ||
        (issue!=="timeouts" && 100 * p.confirmed <= (p.confirmed + p.failed) * (settings.urgent??rule.settings.urgent)))
    ) {
      patch.escalated = at;
      await notifyGuest(tx,plan,i,true,rule.settings.email,at);
      await record(tx, "Escalated", label(i));
    }
  }
  if (status !== i.status) {
    patch.status = status;
    await record(tx, status, label(i));
  }
  if (Object.keys(patch).length) await tx.fleetIncident.update({ where: { id: i.id }, data: patch });
}

async function update(tx:Tx,h:Hotel,i:FleetIncident,rule:Rule,at:Date) {
  const now=at.getTime(), cfg=rule.settings, report=fresh(h,now);
  const predicted=!!report && h.forecastKeys.includes(i.service);
  const state=h.serviceChecks.find(s=>s.startsWith(i.service+":"))?.split(":")[1];
  const good=report && state==="up" && !predicted;
  const elapsed=good && i.goodAt ? report.at-i.goodAt.getTime() : null;
  const closed=!h.keyHash || (report && i.simulated!==h.healthSimulated) ? "Enrollment or source changed" :
    elapsed!==null && elapsed>=30000 && elapsed<=180000 ? "Verified healthy" : null;
  const job=i.taskId ? await tx.fleetTask.findUnique({where:{id:i.taskId}}) : null;
  const patch:Prisma.FleetIncidentUpdateInput={};
  if (report && h.healthScore!==i.score) patch.score=h.healthScore!;
  let status = i.status;
  let failed=false;
  let recorded="";
  if (job && job.slot && job.expires<=at) {
    const final=job.state==="claimed"?"unconfirmed":"expired";
    const done=await tx.fleetTask.updateMany({where:{id:job.id,state:job.state,slot:h.id},
      data:{state:final,finished:at,slot:null,outcome:"Repair deadline elapsed."}});
    if (!done.count) return;
    job.state=final;job.slot=null;
  }
  if (job && !job.slot) {
    failed=job.state!=="completed";
    status=failed ? "Repair "+job.state : "Awaiting verification";
    await record(tx,status,label(i)+" · "+job.id,failed?409:202);
    recorded=status;
    patch.taskId=null;
  }
  if (closed) {
    patch.slot=null;patch.closed=at;status=closed;
  } else {
    if (good && (elapsed===null || elapsed<0 || elapsed>180000)) patch.goodAt=new Date(report.at);
    if (!good && i.goodAt) patch.goodAt=null;
    if (cfg.enabled && !good && !i.escalated && !i.ackAt && (failed || (report && (h.healthScore!<=cfg.urgent || state==="down")) ||
        now-i.opened.getTime()>=cfg.delay*minute)) {
      patch.escalated=at;
      if (cfg.email!=="off") await enqueue(tx,i.id,true,i.simulated);
      await record(tx,"Escalated",label(i)+" · "+(failed?"Recovery failed":!report?"No fresh checks":"Score or deadline"));
    }
    if (!job?.slot && !i.ackAt && !failed) {
      if (!cfg.enabled) status="Paused";
      else if (!report || !state || state==="unknown") status="Awaiting fresh checks";
      else if (good) status="Confirming recovery";
      else if (state==="up") status="Monitoring for recurrence";
      else if (!predicted) status="Fault still present";
      else if (i.attempts>=cfg.limit) {
        if (!job && status!=="Awaiting verification" && !status.startsWith("Repair ")) status="Attempt limit reached";
      } else if (!job) {
        const hold = await permitted(tx,rule,h,i,now);
        if (hold) status=hold;
        else {
          const cooldown = await tx.fleetIncident.findFirst({where:{hotelId:h.id,service:i.service,
            attempted:{gt:new Date(now-cfg.cooldown*minute)}},select:{id:true}});
          if (cooldown) status="Cooldown";
          else {
            const taskId=randomUUID();
            const inserted=await tx.fleetTask.createMany({skipDuplicates:true,data:[{
              id:taskId,hotelId:h.id,slot:h.id,actor:rule.actor,actorId:rule.actorId,kind:"repair",
              target:"Automatic recovery · "+i.service,state:"queued",expires:new Date(now+90000),
              payload:{kind:"repair",incident:i.id,service:i.service,simulated:i.simulated,version:rule.version},
            }]});
            if (inserted.count) {
              patch.taskId=taskId;patch.attempts={increment:1};patch.attempted=at;
              status="Repair queued";
              await record(tx,"Queued",label(i)+" · "+taskId+" · rule "+rule.version+" by "+rule.actor,202);
            } else status="Hotel busy";
          }
        }
      }
    }
  }
  if (status!==i.status) {
    patch.status=status;
    if (status!==recorded) await record(tx,status,label(i));
  }
  if (Object.keys(patch).length) await tx.fleetIncident.update({where:{id:i.id},data:patch});
}

// Triggered by the hub clock, independently of guest traffic and service scores.
// Only accepted reports can confirm recovery. A sweep is never a heartbeat.
async function checkReporting(tx:Tx,h:Hotel,i:FleetIncident|undefined,rule:Rule,at:Date) {
  // A concurrent heartbeat can commit after the sweep took its timestamp.
  if (h.received && h.received>at) return;
  if (!i && (!rule.settings.enabled || !h.keyHash || !h.received || +at-+h.received<=reportLifetime)) return;
  const plan=await hotelPlan(tx,h.id);
  const s=plan.settings;
  const enabled=rule.settings.enabled && s.enabled && s.silenceMinutes>0;
  const late=overdue(h.received,at,s.silenceMinutes);
  if (!i) {
    if (!enabled || !late || !h.received) return;
    const report=h.healthReport as {journeys?:{simulated?:boolean};quality?:{simulated?:boolean}} | null;
    const simulated=h.healthSimulated || !!report?.journeys?.simulated || !!report?.quality?.simulated ||
      await simulationOnly(tx,h.id,at);
    const incident=await tx.fleetIncident.create({data:{
      hotelId:h.id,service:reportingService,slot:h.id+":"+reportingService,opened:at,
      reason:"Last report before interruption: "+h.received.toISOString()+" (timeout "+s.silenceMinutes+" min)",
      status:"Reporting interrupted",score:0,simulated,
    }});
    await record(tx,"Alert opened",label(incident)+" · "+incident.reason);
    await notifyGuest(tx,plan,incident,false,rule.settings.email,at);
    return;
  }
  const fresh=h.received && +at-+h.received<=reportLifetime ? h.received : null;
  const span=fresh && i.goodAt ? +fresh-+i.goodAt : null;
  const close=!h.keyHash || !h.received ? "Enrollment changed" :
    !s.enabled || !s.silenceMinutes ? "Reporting alerts disabled" :
    span!==null && span>=30000 && span<=reportLifetime ? "Reporting restored" : null;
  const status=close ?? (fresh ? "Confirming recovery" : "Reporting interrupted");
  const patch:Prisma.FleetIncidentUpdateInput={};
  if (close) {
    patch.slot=null;
    patch.closed=at;
  } else {
    if (fresh && (span===null || span<0 || span>reportLifetime)) patch.goodAt=fresh;
    if (!fresh && i.goodAt) patch.goodAt=null;
    if (enabled && late && !i.ackAt && !i.escalated && +at-+i.opened >= (s.delay??rule.settings.delay)*minute) {
      patch.escalated=at;
      await notifyGuest(tx,plan,i,true,rule.settings.email,at);
      await record(tx,"Escalated",label(i));
    }
  }
  if (i.status!==status) {
    patch.status=status;
    await record(tx,status,label(i));
  }
  if (Object.keys(patch).length) await tx.fleetIncident.update({where:{id:i.id},data:patch});
}

export async function review(tx:Tx, hotelId:string, at:Date, monitorSilence=true) {
  const locked=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "FleetHotel" WHERE id=${hotelId} FOR UPDATE SKIP LOCKED`;
  if (!locked.length) return;
  const h=await tx.fleetHotel.findUniqueOrThrow({where:{id:hotelId},select});
  const rule=await rules(tx);
  const incidents=await tx.fleetIncident.findMany({where:{hotelId,closed:null},orderBy:{opened:"asc"}});
  const report=fresh(h,at.getTime());
  if (rule.settings.enabled && report && h.healthScore!<=rule.settings.threshold) {
    for (const service of h.forecastKeys) {
      if (incidents.some(i=>i.service===service)) continue;
      const reason=report.predictions.find(p=>p.id===service)?.reason;
      if (!reason) continue;
      const i=await tx.fleetIncident.create({data:{hotelId,service,opened:at,slot:hotelId+":"+service,
        score:h.healthScore!,reason,simulated:h.healthSimulated,status:"New"}});
      await record(tx,"Alert opened",label(i)+" · "+reason+" · score "+i.score);
      if (rule.settings.email==="all") await enqueue(tx,i.id,false,i.simulated);
      incidents.push(i);
    }
  }
  const gap=incidents.find(i=>i.service===reportingService);
  if (monitorSilence || gap) await checkReporting(tx,h,gap,rule,at);
  for (const i of incidents) {
    if(i.service===reportingService) continue;
    if(i.service.startsWith("guest-"))await updateGuest(tx,h,i,rule,at);
    else await update(tx,h,i,rule,at);
  }
}

export async function sweep(db:PrismaClient, at=new Date(), monitorSilence=true) {
  // Only revisit a quiet site when its state can change. Recheck the policy and
  // receipt under the hotel lock before opening, escalating or closing anything.
  const cfg=(await rules(db)).settings;
  const cutoff=new Date(+at-reportLifetime);
  const rows=await db.$queryRaw<{id:string}[]>`
    WITH reporting AS (
      SELECT h.id,h.received,h."keyHash" IS NOT NULL AS enrolled,
        COALESCE((p.settings->>'enabled')::boolean,true) AS enabled,
        COALESCE((p.settings->>'silenceMinutes')::int,${defaultSilence}::int) AS timeout,
        COALESCE((p.settings->>'delay')::int,${cfg.delay}::int) AS delay,
        i.opened,i."goodAt",i."ackAt",i.escalated
      FROM "FleetHotel" h LEFT JOIN "HotelGuestPolicy" p ON p."hotelId"=h.id
      LEFT JOIN "FleetIncident" i ON i."hotelId"=h.id AND i.service=${reportingService} AND i.closed IS NULL
      WHERE h.received<${cutoff} OR i.id IS NOT NULL
    )
    SELECT id FROM "FleetHotel" WHERE cardinality("forecastKeys")>0 AND received>=${cutoff}
    UNION SELECT "hotelId" FROM "FleetIncident" WHERE closed IS NULL AND service<>${reportingService}
    UNION SELECT id FROM reporting WHERE
      (opened IS NOT NULL AND (NOT enrolled OR NOT enabled OR timeout=0 OR received IS NULL
        OR "goodAt" IS NOT NULL OR received>=${cutoff}))
      OR (${cfg.enabled} AND enabled AND enrolled AND timeout>0 AND received<${cutoff}
        AND received<=${at}::timestamp-make_interval(mins=>timeout)
        AND ((opened IS NULL AND ${monitorSilence}) OR ("ackAt" IS NULL AND escalated IS NULL
          AND opened<=${at}::timestamp-make_interval(mins=>delay))))`;
  let errors=0;
  async function worker() {
    for(let row=rows.pop();row;row=rows.pop()) {
      const key=row.id;
      try {await db.$transaction(tx=>review(tx,key,at,monitorSilence));} catch {errors++;}
    }
  }
  await Promise.all(Array.from({length:4},worker));
  if (errors) throw Error(errors+" hotel evaluations failed");
}

export function startAutomation(app:FastifyInstance, db:PrismaClient) {
  // Let reporters reconnect after a hub restart before declaring new outages.
  const readyAt=Date.now()+90000;
  let running=false;
  const run=async()=>{
    if (running) return;
    running=true;
    try {await sweep(db,new Date(),Date.now()>=readyAt);if (Date.now()>=readyAt) await openReleases(db);await pruneHours(db,Date.now());await pruneUsage(db,Date.now());} catch {app.log.error("Fleet automation cycle incomplete. Retrying next cycle.");}
    finally {running=false;}
  };
  let mailing=false;
  const notify=async()=>{
    if(mailing) return;
    mailing=true;
    try {
      const config=await rules(db);
      const sent=await Promise.allSettled([
        runGuestMail(db,config.settings.enabled),
        config.settings.enabled ? deliver(db) : Promise.resolve(),
        config.settings.enabled && config.settings.email!=="off" && mailReady() ? dispatch(db) : Promise.resolve()
      ]);
      if(sent.some(r=>r.status==="rejected"))app.log.error("Fleet mail cycle incomplete. Retrying next cycle.");
    } catch {app.log.error("Fleet mail cycle failed.");}
    finally {mailing=false;}
  };
  const mailTimer=setInterval(notify,30000);
  mailTimer.unref();
  const timer=setInterval(run,15000);
  timer.unref();
  app.addHook("onClose",async()=>{clearInterval(timer);clearInterval(mailTimer);});
  void run();
  void notify();
}

type Guard=(req:FastifyRequest,reply:FastifyReply)=>Promise<unknown>;
export function registerAutomation(app:FastifyInstance,db:PrismaClient,admin:Guard) {
  const path="/api/fleet/automation";
  app.get(path,{preHandler:admin},async(req,reply)=>{
    const params=z.strictObject({page:z.coerce.number().int().min(1).max(100000).default(1),
      view:z.enum(["open","urgent","reporting","closed"]).default("open")}).safeParse(req.query);
    if (!params.success) return reply.badRequest("Invalid incident search.");
    const {view,page}=params.data;
    const where={closed:view==="closed"?{not:null}:null,...(view==="reporting"?{service:reportingService}:{}),...(view==="urgent"?{escalated:{not:null},ackAt:null}:{})};
    const [rule,open,urgent,reporting,total,rows]=await Promise.all([rules(db),
      db.fleetIncident.count({where:{closed:null}}),
      db.fleetIncident.count({where:{closed:null,escalated:{not:null},ackAt:null}}),
      db.fleetIncident.count({where:{closed:null,service:reportingService}}),
      db.fleetIncident.count({where}),
      db.fleetIncident.findMany({where,take:25,skip:(page-1)*25,orderBy:view==="closed"?[{closed:"desc"},{id:"asc"}]:
        [{escalated:{sort:"desc",nulls:"last"}},{opened:"desc"},{id:"asc"}]})]);
    const names=new Map((await db.fleetHotel.findMany({where:{id:{in:rows.map(i=>i.hotelId)}},
      select:{id:true,name:true}})).map(h=>[h.id,h.name]));
    return {mailReady:mailReady(),version:rule.version,settings:rule.settings,actor:rule.actor,open,urgent,reporting,total,
      rows:rows.map(i=>({...i,name:names.get(i.hotelId)??i.hotelId}))};
  });
  app.post(path,{preHandler:admin},async(req,reply)=>{
    const parsed=z.strictObject({version:z.number().int().min(0).max(2147483646),settings:policy}).safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Check rule values, limits and service selections.");
    const {version,settings}=parsed.data;
    if (settings.email!=="off" && !mailReady()) return reply.badRequest("Configure fleet email delivery first.");
    const actor=req.account!.username;
    const saved=await db.$transaction(async tx=>{
      const data={version:version+1,settings,actor,actorId:req.account!.id};
      const write=version===0?await tx.fleetPolicy.createMany({data:[{id,...data}],skipDuplicates:true}):
        await tx.fleetPolicy.updateMany({where:{id,version},data});
      if (!write.count) return false;
      const cancelled=settings.enabled && settings.email==="all" ? 0 : await tx.fleetNotice.updateMany({where:{state:"pending",
        ...(settings.enabled && settings.email!=="off" ? {urgent:false} : {})},
        data:{state:"closed"}}).then(v=>v.count);
      if (cancelled) await record(tx,"Pending email notices cancelled",String(cancelled),200,actor);
      await record(tx,"Rules saved","v"+data.version+" · "+JSON.stringify(settings),200,actor);
      return true;
    });
    if (!saved) return reply.conflict("Another admin changed these rules. Reload before saving.");
    return {version:version+1};
  });
  app.post(path+"/:id/ack",{preHandler:admin},async(req,reply)=>{
    const key=(req.params as {id:string}).id;
    const expected=z.strictObject({urgent:z.boolean()}).safeParse(req.body);
    if (!expected.success) return reply.badRequest("Refresh the incident.");
    const result=await db.$transaction(async tx=>{
      const incident=await tx.fleetIncident.findUnique({where:{id:key}});
      if (!incident) return false;
      await tx.$queryRaw`SELECT id FROM "FleetHotel" WHERE id=${incident.hotelId} FOR UPDATE`;
      const saved=await tx.fleetIncident.updateMany({where:{id:key,ackAt:null,closed:null,
        escalated:expected.data.urgent?{not:null}:null},data:{ackBy:req.account!.username,ackAt:new Date()}});
      if (!saved.count) return false;
      if (incident.taskId) {
        const cancelled=await tx.fleetTask.updateMany({where:{id:incident.taskId,state:"queued"},
          data:{state:"cancelled",slot:null,finished:new Date(),outcome:"Incident acknowledged."}});
        if (cancelled.count) await record(tx,"Repair cancelled after acknowledgement",incident.taskId,200,req.account!.username);
      }
      await record(tx,"Acknowledged",label(incident),200,req.account!.username);
      return true;
    });
    if (!result) return reply.conflict("Incident changed. Review it again.");
    return reply.code(204).send();
  });
}
