import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Prisma, type FleetImprovement, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { visibility } from "./access.js";
import { compile, currentPatch, hash, source, validateCode } from "./code-review.js";
import { matchesDrill } from "./drill-review.js";
import { summary } from "./journeys.js";

const HOUR=3600000;
const profiles=z.enum(["burst-wifi","burst-room","burst-cast","burst-iptv","early-wifi","early-room"]);
type Profile=z.infer<typeof profiles>;
type Tx=Prisma.TransactionClient;
type Evidence={code?:boolean;sharedHours?:number;failed:number;timeouts:number;hours:number;holds:number;recovered:number;completed:number};
type Sample=Omit<Evidence,"holds"> & {failedHours:number;timeoutHours:number} & {hotelId:string; revision:number; service:string; journey:unknown};
const states=["queued","testing","failed","review","approved","rejected","expired","superseded"] as const;
const choices={
  shared:["Compare the affected hours with gateway failovers and packet loss before tuning retries.","Compare service timestamps and controller restarts to rule out a shared reporting gap."],
  burst:["Compare blocked attempts with timestamps of successful retries.","Check upstream capacity and failure rates before increasing retry frequency."],
  early:["Compare acknowledgement latency with the first verification tick.","Check for missing telemetry and bridge connectivity before polling earlier."],
};
export function proposal(profile:Profile,evidence?:Evidence) {
  const [mode,service]=profile.split("-");
  const label=({wifi:"Wi-Fi",room:"Room controls",cast:"Casting",iptv:"IPTV"} as Record<string,string>)[service];
  const early=mode==="early";
  return {label,setting:"GUEST_RECOVERY_PROFILE="+profile,
    cause:(evidence?.sharedHours??0)>=2?
      "At least one other service also failed or timed out in "+evidence?.sharedHours+" of the affected hours. Check shared connectivity and controller health first. Hourly overlap alone cannot establish a common cause.":
      early?"Delayed confirmation may leave a completed action waiting for verification. Missing reports can look the same.":
      "The 30-second cooldown held recovery attempts after a successful retry. Upstream instability may also be contributing.",
    change:early?"Check an unconfirmed action after 10 seconds instead of 15. Never replay the guest command.":
      "Reduce the cooldown after a successful service retry to 15 seconds on this path. Keep failure backoff and concurrency limits.",
    measure:early?"Checks by 10 seconds":"Retries admitted at 20-second intervals",
    risk:early?"An earlier check can miss a slow acknowledgement.":"More retries could increase load on an unstable dependency."};
}
function audit(tx:Tx,id:string,event:string,actor="Aurora improvement agent") {
  return tx.auditEvent.create({data:{username:actor,method:"AUTO",route:"/fleet/improvements/"+event,target:id,status:200}});
}
async function enqueue(db:PrismaClient,hotelId:string|null,revision:number,profile:Profile,evidence:Evidence,now:Date,actor?:string) {
  const fingerprint=JSON.stringify([hotelId,revision,profile,...(evidence.code?["code"]:[]),Math.floor(+now/(24*HOUR))]);
  return db.$transaction(async tx=>{
    const id=randomUUID();
    const r=await tx.fleetImprovement.createMany({data:[{id,hotelId,revision,profile,evidence,created:now,updated:now,
      fingerprint,state:"queued"}],skipDuplicates:true});
    if(r.count)await audit(tx,id,"queued",actor);
    return r.count;
  });
}

function eligibleJourney(input:unknown,now:number) {
  const j=summary.safeParse(input);
  if(j.success&&!j.data.simulated&&j.data.retryEnabled&&j.data.profile==="default"&&
    now-j.data.at<=180000&&j.data.at<=now+10000)return j.data;
}

export function selectProfiles(r:Sample,now:number) {
  const j=eligibleJourney(r.journey,now);
  const eligible:Profile[]=[];
  if(!j || r.hours<2)return eligible;
  const path=j.paths.find(p=>p.id===r.service);
  if(!path)return eligible;
  const burst=profiles.safeParse("burst-"+r.service), early=profiles.safeParse("early-"+r.service);
  if(burst.success && (path.holds??0)>=2 && r.failed>=3 && r.failedHours>=2)eligible.push(burst.data);
  if(early.success && r.timeouts>=3 && r.timeoutHours>=2 && (path.timedOut??0)>0)eligible.push(early.data);
  return eligible;
}

// One scan across the last 24 completed UTC hours. Cap inserts per sweep.
// Distinct hours avoid counting restart fragments as independent incidents.
export async function scan(db:PrismaClient,now=new Date()) {
  const end=Math.floor(+now/HOUR)*HOUR;
  const rows=await db.$queryRaw<Sample[]>`
    WITH measurements AS (
      SELECT "hotelId",service,hour,failed,"timedOut",recovered,confirmed
      FROM "JourneyHour"
      WHERE NOT simulated AND hour>=${new Date(end-24*HOUR)} AND hour<${new Date(end)}
        AND service IN ('wifi','cast','iptv','room')
    ), shared AS (
      SELECT "hotelId",hour,true AS overlap FROM measurements
      WHERE failed>0 OR "timedOut">0 GROUP BY "hotelId",hour HAVING count(DISTINCT service)>=2
    ), recent AS (
      SELECT "hotelId",service,count(DISTINCT hour)::int AS hours,
        (count(DISTINCT hour) FILTER (WHERE overlap AND (failed>0 OR "timedOut">0)))::int AS "sharedHours",
        (count(DISTINCT hour) FILTER (WHERE failed>0))::int AS "failedHours",
        (count(DISTINCT hour) FILTER (WHERE "timedOut">0))::int AS "timeoutHours",
        sum(failed)::float8 AS failed, coalesce(sum("timedOut"),0)::float8 AS timeouts,
        sum(recovered)::float8 AS recovered,sum(confirmed+failed)::float8 AS completed
      FROM measurements LEFT JOIN shared USING ("hotelId",hour)
      GROUP BY "hotelId",service HAVING count(DISTINCT hour) FILTER (WHERE failed>0 OR "timedOut">0)>=2
    )
    SELECT r.*,h."accessRevision" AS revision,h."healthReport"->'journeys' AS journey
    FROM recent r JOIN "FleetHotel" h ON h.id=r."hotelId"
    WHERE h."keyHash" IS NOT NULL AND h."supportHeldAt" IS NULL AND NOT h."healthSimulated"
      AND h.received>=${new Date(+now-180000)} AND h.received<=${now}
      AND (r.failed>=3 OR r.timeouts>=3)
      AND NOT EXISTS (SELECT 1 FROM "FleetImprovement" i WHERE i."hotelId"=h.id AND i.revision=h."accessRevision"
        AND split_part(i.profile,'-',2)=r.service AND (i.created>=${new Date(+now-24*HOUR)} OR i.state IN ('queued','testing','review')))
    ORDER BY r.failed+r.timeouts DESC, h.id, r.service`;
  let count=0;
  for(const r of rows){
    const {failed,timeouts,hours,recovered,completed}=r;
    const selected=selectProfiles(r,+now);
    if(!selected.length)continue;
    const holds=summary.parse(r.journey).paths.find(p=>p.id===r.service)?.holds??0;
    for(const profile of selected)count+=await enqueue(db,r.hotelId,r.revision,profile,{failed,timeouts,hours,holds,recovered,completed,sharedHours:r.sharedHours??0,code:process.env.AURORA_CODE_LAB==="1"},now);
    if(count>=50)break;
  }
  lastScan=new Date();
  return count;
}

export async function exercise(db:PrismaClient,actor:string,now=new Date(),code=false) {
  let n=0;
  for(const profile of profiles.options)n+=await enqueue(db,null,0,profile,
    {code,hours:2,failed:6,timeouts:4,holds:5,completed:80,recovered:2},now,actor);
  return n;
}

// The local model ranks competing investigation steps from fixed, relevant
// choices. No site or guest text, identifiers, executable output or tools.
export async function triage(profile:Profile,e:Evidence,request=fetch) {
  const mode=process.env.AURORA_BRIEF_MODEL;
  const options=choices[(e.sharedHours??0)>=2?"shared":profile.startsWith("early-")?"early":"burst"];
  const fallback={model:"rules",check:options[0]};
  if(mode!=="1"&&mode!=="desktop")return fallback;
  const hint={sharedFailures:(e.sharedHours??0)>=2,service:profile.split("-")[1],repeat:e.hours>=4?"many hours":"a few hours",
    failures:e.failed>e.timeouts?"more failures":"more or equal timeouts",recentHolds:e.holds>0,priorRecovery:e.recovered>0};
  try {
    const host=mode==="desktop"?"host.docker.internal":"127.0.0.1";
    const res=await request("http://"+host+":11434/api/generate",{method:"POST",redirect:"error",
      headers:{"content-type":"application/json"},signal:AbortSignal.timeout(6500),
      body:JSON.stringify({model:"gemma3:4b",stream:false,keep_alive:"2m",options:{temperature:0,num_predict:32},
        prompt:"Choose the most useful next diagnostic check to distinguish the possible causes. Return its zero-based index. "+JSON.stringify({hint,options}),
        format:{type:"object",properties:{index:{type:"integer",enum:[0,1]}},required:["index"],additionalProperties:false}})});
    if(!res.ok||!res.body){await res.body?.cancel();return fallback;}
    const stream=res.body.getReader();let raw="";
    const decoder=new TextDecoder();
    while(true){
      const part=await stream.read();if(part.done)break;
      raw+=decoder.decode(part.value,{stream:true});
      if(raw.length>8192){await stream.cancel();return fallback;}
    }
    const {index}=z.strictObject({index:z.number().int().min(0).max(1)}).parse(JSON.parse(JSON.parse(raw).response));
    return {model:"Gemma 3",check:options[index]};
  }catch{return fallback;}
}

const digest=z.string().regex(/^[0-9a-f]{64}$/);
const result=z.strictObject({role:z.enum(["baseline","candidate"]),profile:profiles,digest,
  success:z.number().int().min(0).max(24),calls:z.number().int().min(0).max(24),
  failures:z.literal(1),parallel:z.literal(1),blocked:z.literal(0)});
export function validateLab(profile:Profile,data:unknown,expected:string) {
  const parsed=z.array(result).length(2).safeParse(data);
  if(!parsed.success)return null;
  const [base,trial]=parsed.data;
  const early=profile.startsWith("early-");
  if(base.role!=="baseline"||trial.role!=="candidate"||
    parsed.data.some(r=>r.digest!==expected||r.profile!==profile)||
    base.success!==(early?0:12)||base.calls!==(early?24:12)||trial.success!==24||trial.calls!==24)return null;
  return {before:base.success,after:trial.success,callsBefore:base.calls,callsAfter:trial.calls,digest:expected};
}
function engineDigest(code=false){
  if(code && import.meta.url.endsWith(".ts"))return hash(compile(source()));
  return createHash("sha256").update(readFileSync(new URL(import.meta.url.endsWith(".ts")?"../alerts/experience.ts":"../alerts/experience.js",import.meta.url))).digest("hex");
}
async function expire(db:PrismaClient,now:Date) {
  const rows=await db.fleetImprovement.findMany({where:{OR:[
    {state:"testing",until:{lte:now}},{state:{in:["review","queued"]},created:{lt:new Date(+now-24*HOUR)}}]},take:100});
  for(const row of rows)await db.$transaction(async tx=>{
    const changed=await tx.fleetImprovement.updateMany({where:{id:row.id,state:row.state,lease:row.lease},data:{state:"expired",updated:now,lease:null}});
    if(changed.count)await audit(tx,row.id,"expired");
  });
}
const workerKey="improvement-code-worker";
let lastScan:Date|undefined;

// Return only counts, never a second unscoped list of property reports.
async function coverage(db:PrismaClient){
  const now=Date.now();
  const [worker,reports]=await Promise.all([
    db.siteConfig.findUnique({where:{id:workerKey},select:{updatedAt:true}}),
    db.$queryRaw<{simulated:boolean;journey:unknown}[]>`SELECT "healthSimulated" AS simulated,
      "healthReport"->'journeys' AS journey FROM "FleetHotel"
      WHERE "keyHash" IS NOT NULL AND "supportHeldAt" IS NULL
        AND received>=${new Date(now-180000)} AND received<=${new Date(now)}`
  ]);
  let eligible=0, simulated=0;
  for(const {simulated:fixture,journey} of reports){
    if(fixture||(journey as {simulated?:boolean}|null)?.simulated)simulated++;
    else if(eligibleJourney(journey,now))eligible++;
  }
  return {eligible,simulated,workerAt:worker?.updatedAt??null,scanAt:lastScan??null};
}

export async function claim(db:PrismaClient,now=new Date(),code=false) {
  if(code)await db.siteConfig.upsert({where:{id:workerKey},create:{id:workerKey,payload:{},updatedAt:now},update:{updatedAt:now}});
  await expire(db,now);
  return db.$transaction(async tx=>{
    const rows=await tx.$queryRaw<{id:string;profile:string;risk:boolean}[]>`SELECT id,profile,
      coalesce((evidence->>'sharedHours')::int>=2,false) OR (evidence->>'recovered')::int=0 AS risk FROM "FleetImprovement"
      WHERE state='queued' AND COALESCE((evidence->>'code')::boolean,false)=${code} AND created>=${new Date(+now-24*HOUR)} ORDER BY created,id LIMIT ${code?6:12} FOR UPDATE SKIP LOCKED`;
    if(!rows.length)return null;
    const lease=randomUUID();
    await tx.fleetImprovement.updateMany({where:{id:{in:rows.map(r=>r.id)}},data:{
      state:"testing",lease,until:new Date(+now+5*60000),updated:now}});
    for(const r of rows)await audit(tx,r.id,"testing");
    return {lease,rows};
  });
}

// Called only by the local operator CLI. There is no HTTP result submission.
export async function finish(db:PrismaClient,lease:string,results:unknown[]) {
  const rows=await db.fleetImprovement.findMany({where:{state:"testing",lease}});
  let passed=0;
  const expected=engineDigest(rows.some(r=>(r.evidence as Evidence).code));
  for(const row of rows) {
    const profile=profiles.parse(row.profile);
    const inputs=results.filter(r=>(r as any)?.profile===profile);
    const proof=(row.evidence as Evidence).code?validateCode(profile,inputs,expected):validateLab(profile,inputs,expected);
    const review=proof?{...proof,...await triage(profile,row.evidence as Evidence)}:null;
    const now=new Date();
    await db.$transaction(async tx=>{
      const changed=await tx.fleetImprovement.updateMany({where:{id:row.id,state:"testing",lease,until:{gt:now}},
        data:{state:review?"review":"failed",results:review??Prisma.DbNull,updated:now,lease:null,until:null}});
      if(!changed.count)return;
      if(review)passed++;
      await audit(tx,row.id,review?"submitted":"failed");
    });
  }
  return {tested:rows.length,passed};
}

type Guard=(req:FastifyRequest,reply:FastifyReply)=>Promise<unknown>;
const root="/api/fleet/improvements";
const available=(r:Pick<FleetImprovement,"hotelId"|"revision">,h:{accessRevision:number;keyHash:string|null;supportHeldAt:Date|null}|null)=>
  !r.hotelId||!!(h?.keyHash&&!h.supportHeldAt&&h.accessRevision===r.revision);
export function registerImprovements(app:FastifyInstance,db:PrismaClient,read:Guard,admin:Guard){
  app.get(root,{preHandler:read},async(req,reply)=>{
    const actor=req.account!;
    if(!["ADMINISTRATOR","IT_TECHNICIAN"].includes(actor.role))return reply.forbidden();
    const params=z.strictObject({state:z.enum(states).optional(),page:z.coerce.number().int().min(1).max(100000).default(1)}).safeParse(req.query);
    if(!params.success)return reply.badRequest();
    const {state,page}=params.data;
    const where:Prisma.FleetImprovementWhereInput={
      ...(state==="superseded"?{state:"expired",reason:{startsWith:"Superseded."}}:
        state==="expired"?{state,reason:null}:{state}),...(actor.role==="ADMINISTRATOR"?{}:
      {hotel:{is:visibility(actor).where}})};
    const [total,rows]=await Promise.all([db.fleetImprovement.count({where}),db.fleetImprovement.findMany({
      where,orderBy:[{created:"desc"},{id:"asc"}],take:30,skip:(page-1)*30,
      include:{hotel:{select:{name:true,accessRevision:true,keyHash:true,supportHeldAt:true}}}})]);
    const codeEnabled=process.env.AURORA_CODE_LAB==="1";
    return {codeEnabled,coverage:codeEnabled&&actor.role==="ADMINISTRATOR"?await coverage(db):undefined,total,rows:rows.map(({hotel,lease,until,fingerprint,...r})=>({
      ...r,state:r.state==="expired" && r.reason?.startsWith("Superseded.")?"superseded":r.state,hotel:hotel?.name??"Local validation",valid:available(r,hotel) && Date.now()-+r.created<24*HOUR && matchesDrill(r.results??{},r.evidence,(r.evidence as {drillId?:string}).drillId),
      ...proposal(profiles.parse(r.profile),r.evidence as Evidence),
      ...((r.evidence as Evidence).code && {change:r.profile.startsWith("early-")?
        r.profile==="early-room"&&"drillId" in (r.evidence as Evidence)?
          "Check small queues at ten seconds. If the bridge reports the old state, read it once more on the normal tick without repeating the command.":
        "Check small pending queues at ten seconds. Retain normal timing when the queue grows.":
        "Shorten the cooldown only after a fast successful retry. Preserve backoff during slow responses and failures."})
    }))};
  });
  app.post(root+"/scan",{preHandler:admin},async(req,reply)=>{
    const q=z.strictObject({lab:z.boolean(),code:z.boolean().optional()}).safeParse(req.body);
    if(!q.success)return reply.badRequest();
    if(q.data.code && (!q.data.lab||process.env.AURORA_CODE_LAB!=="1"))return reply.badRequest();
    return {added:q.data.lab?await exercise(db,req.account!.username,new Date(),q.data.code):await scan(db)};
  });
  app.post(root+"/:id/decision",{preHandler:admin},async(req,reply)=>{
    const body=z.strictObject({decision:z.enum(["approved","rejected"]),reason:z.string().trim().min(8).max(500),drillId:z.string().regex(/^[0-9a-f]{64}$/).optional(),patchId:z.string().regex(/^[0-9a-f]{64}$/).optional()}).safeParse(req.body);
    if(!body.success)return reply.badRequest("Include the engineering rationale.");
    const id=(req.params as {id:string}).id;
    const actor=req.account!.username;
    const ok=await db.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM "FleetImprovement" WHERE id=${id} FOR UPDATE`;
      const r=await tx.fleetImprovement.findUnique({where:{id}});
      if(!r||r.state!=="review"||!r.results)return false;
      if(!matchesDrill(r.results,r.evidence,body.data.drillId))return false;
      if(!!(r.evidence as Evidence).code!==!!(r.results as {code?:unknown}).code)return false;
      if(body.data.decision==="approved" && (r.evidence as Evidence).code &&
        !currentPatch(r.profile,r.results,body.data.patchId))return false;
      if(r.hotelId)await tx.$queryRaw`SELECT id FROM "FleetHotel" WHERE id=${r.hotelId} FOR UPDATE`;
      const hotel=r.hotelId?await tx.fleetHotel.findUnique({where:{id:r.hotelId}}):null;
      if(body.data.decision==="approved" && (!available(r,hotel)||Date.now()-+r.created>24*HOUR||
        (r.results as {digest:string}).digest!==engineDigest(!!(r.evidence as Evidence).code)))return false;
      const changed=await tx.fleetImprovement.updateMany({where:{id,state:"review"},data:{
        state:body.data.decision,reason:body.data.reason,reviewedBy:actor,updated:new Date()}});
      if(changed.count)await audit(tx,id,body.data.decision,actor);
      return !!changed.count;
    });
    if(!ok)return reply.conflict("Only a current, passing and undecided proposal is eligible. Refresh the queue.");
    return {id,state:body.data.decision};
  });
}

export function startImprovements(app:FastifyInstance,db:PrismaClient){
  let busy=false;
  const run=async()=>{
    if(busy)return;
    busy=true;
    try {await expire(db,new Date());await scan(db);}
    catch {app.log.error("Improvement scan incomplete. Retrying next cycle.");}
    finally {busy=false;}
  };
  const timer=setInterval(run,10*60000);timer.unref();
  app.addHook("onClose",async()=>clearInterval(timer));
  void run();
}
