import {randomUUID} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import type {PrismaClient} from "@prisma/client";
import {z} from "zod";
import {compile,currentPatch,hash,source,validateCode} from "./code-review.js";

const profiles=["burst-cast","burst-iptv","burst-wifi","early-room"] as const;
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const count=z.number().int().min(0).max(32);
const stats=z.strictObject({
  actions:z.literal(16),confirmed:count,writes:count,reads:count,first503:count,retryOK:count,
  unavailable:count,probeMatches:count,checkAt:z.array(z.number().int().min(0).max(60000)).max(32),
  holds:count,endpoint:z.string().max(64)
});
const scenario=z.strictObject({
  path:z.enum(["cast","iptv","wifi","room"]),mode:z.enum(["healthy","offline","fault","slow"]),
  base:stats,after:stats,undo:stats
});
const drill=z.strictObject({
  patchId:digest,reportHash:digest,at:z.number().int().positive(),cases:z.array(scenario).min(3).max(4)
});
const input=z.object({
  expected:digest,withheld:z.array(z.unknown()).length(0),tasks:z.literal(0),
  matrix:z.array(scenario).length(13),
  results:z.array(z.looseObject({profile:z.enum(profiles)})).length(4),
  reviews:z.array(z.object({profile:z.enum(profiles),state:z.literal("review"),reviewedBy:z.null(),
    created:z.iso.datetime(),results:z.object({code:z.looseObject({id:digest}),model:z.enum(["rules","Gemma 3"]),check:z.string().max(300)}).passthrough()
  })).length(4)
});
const targets=z.array(z.strictObject({profile:z.enum(profiles),id:z.uuid(),patchId:digest})).length(4);
const life=86400000;
function check(ok:unknown):asserts ok {
  if(!ok)throw Error("Review mismatch, stale evidence or unexpected drill results");
}

// Reconstruct in schema order after JSONB persistence. Bind the acknowledgement
// to both the patch (including its rollback) and the exact evidence presented.
export function matchesDrill(results:unknown,evidence:unknown,id?:string){
  const r=results as {drill?:unknown;code?:{id:string}};
  const stored=(evidence as {drillId?:string}).drillId;
  if(!stored && !r.drill)return id===undefined;
  const d=drill.safeParse(r.drill);
  return !!stored && stored===id && d.success && d.data.patchId===r.code?.id && hash(JSON.stringify(d.data))===id;
}

function verifyCases(path:string,cases:z.infer<typeof scenario>[]){
  const room=path==="room";
  const modes=room?["fault","healthy","offline","slow"]:["fault","healthy","offline"];
  check(cases.length===modes.length && modes.every(mode=>cases.some(c=>c.mode===mode)));
  for(const {mode,base,after,undo} of cases){
    check(isDeepStrictEqual(base,undo));
    const want=mode==="offline"?0:16;
    check(after.confirmed===want && base.confirmed===(mode==="fault"?(room?0:8):want));
    check(base.endpoint===after.endpoint);
    if(room){
      check(after.writes===16 && base.writes===16 && base.reads===16 && after.reads===(mode==="slow"?32:16));
      if(mode==="slow")check(isDeepStrictEqual(after.checkAt,Array.from({length:16},()=>[10000,15000]).flat()));
      if(mode==="fault")check(base.unavailable===16 && base.probeMatches===16 && after.unavailable===0);
    }else if(mode==="fault"){
      check(base.first503===16 && after.first503===16 && base.holds>0 && after.holds===0 &&
        after.retryOK===16 && base.writes===24 && after.writes===32);
    }
    if(mode==="healthy"||mode==="offline")check(base.writes===after.writes && base.reads===after.reads);
  }
}

// Trusted operator only. No HTTP import and no lab database restore.
// Lock the four specific local exercises in one transaction, never hotel rows.
export async function attachDrill(db:PrismaClient,raw:string,selection:unknown,commit=false){
  const report=input.parse(JSON.parse(raw)),selected=targets.parse(selection);
  const now=new Date(),reportHash=hash(raw);
  check(report.expected===hash(compile(source())));
  const edits=profiles.map(profile=>{
    const match=selected.find(t=>t.profile===profile);
    const review=report.reviews.find(r=>r.profile===profile);
    check(match && review);
    const at=Date.parse(review.created);
    check(at<=+now && +now-at<life);
    const proof=validateCode(profile,report.results.filter(r=>r.profile===profile),report.expected);
    check(proof && currentPatch(profile,review.results,proof.code.id));
    const path=profile.split("-")[1],cases=report.matrix.filter(c=>c.path===path);
    verifyCases(path,cases);
    const attachment=drill.parse({at,patchId:proof.code.id,reportHash,cases});
    const drillId=hash(JSON.stringify(attachment));
    const room=path==="room",fault=cases.find(c=>c.mode==="fault")!.base;
    check(room?proof.code.id!==match.patchId:proof.code.id===match.patchId);
    const evidence={code:true,drillId,hours:2,sharedHours:0,holds:fault.holds,recovered:fault.confirmed,
      completed:room?0:fault.actions,failed:room?0:fault.actions-fault.confirmed,timeouts:room?fault.actions:0};
    const results={...proof,model:review.results.model,check:review.results.check,drill:attachment};
    return {match,profile,room,results,evidence,drillId};
  });
  return db.$transaction(async tx=>{
    const updates=[];
    for(const {match,profile,room,results,evidence,drillId} of edits){
      await tx.$queryRaw`SELECT id FROM "FleetImprovement" WHERE id=${match.id} AND "hotelId" IS NULL FOR UPDATE`;
      const old=await tx.fleetImprovement.findUniqueOrThrow({where:{id:match.id}});
      check(old.hotelId===null && old.profile===profile && old.reviewedBy===null && !old.lease &&
        old.state==="review" && +now-+old.created<life && (old.evidence as {code?:boolean}).code===true &&
        (old.results as {code:{id:string}}).code.id===match.patchId && !(old.results as {drill?:unknown}).drill);
      if(!room)check(currentPatch(profile,old.results,match.patchId));
      const id=room?randomUUID():old.id;
      updates.push({id,profile,patchId:results.code.id,drillId});
      if(!commit)continue;
      const audit=(target:string,event:string)=>tx.auditEvent.create({data:{target,route:"/fleet/improvements/"+event,
        method:"AUTO",username:"Local drill import",status:200}});
      if(room){
        await tx.fleetImprovement.update({where:{id:old.id},data:{state:"expired",updated:now,
          reason:"Superseded. Missed delayed room confirmations. Replaced by review "+results.code.id}});
        await audit(old.id,"superseded");
        await tx.fleetImprovement.create({data:{id,profile,revision:old.revision,state:"review",fingerprint:"drill:"+drillId,
          created:new Date(results.drill.at),updated:now,results,evidence}});
        await audit(id,"submitted");
      }else{
        await tx.fleetImprovement.update({where:{id},data:{results,evidence,updated:now}});
      }
      await audit(id,"evidence-attached");
    }
    return updates;
  },{timeout:20000});
}
