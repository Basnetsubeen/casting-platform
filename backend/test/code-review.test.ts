import { afterEach,expect,it,vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { buildPatch,compile,currentPatch,hash,source,validateCode } from "../src/fleet/code-review.js";
import { claim,finish,scan } from "../src/fleet/improvements.js";
import { registerFleet } from "../src/fleet/routes.js";
import { bearer,buildTestApp } from "./helpers.js";

const profile="burst-cast";
const expression="track.lastSuccess - now <= 2000 ? track.lastSuccess + 18000 : track.retryAfter";
const base=source();
const patch=buildPatch(profile,expression);
const digest=hash(compile(base));
const baseline={role:"baseline",digest,calls:12,success:12,blocked:0,failures:1,parallel:1,guarded:true};
const candidate={...baseline,role:"candidate",digest:hash(compile(patch.candidate)),calls:24,success:24};
const rollback={...baseline,role:"rollback"};
const input={profile,expression,baseHash:hash(base),sourceHash:hash(patch.candidate),patchHash:hash(patch.patch),
  rollbackHash:hash(patch.rollback),receipts:[baseline,candidate,rollback]};
afterEach(()=>vi.unstubAllEnvs());

it("rejects arbitrary code, invalid timings, unexpected paths and duplicate edit sites",()=>{
  for(const bad of ["",expression+"\n",expression+";process.exit()",expression.replace("18000","1000"),
    expression.replace("track.retryAfter","0"),"import('node:fs')"]){
    expect(()=>buildPatch(profile,bad)).toThrow();
  }
  expect(()=>buildPatch("../../main",expression)).toThrow();
  expect(()=>buildPatch(profile,expression,base+base)).toThrow();
  expect(()=>buildPatch("early-room",expression)).toThrow();
  expect(()=>buildPatch("early-wifi","this.tracks.get(id)!.pending.size <= 9 ? 10000 : 15000")).toThrow();
});

it("requires a different compiled candidate and an identical restored build and behavior",()=>{
  expect(validateCode(profile,[input],digest)?.after).toBe(24);
  for(const receipts of [[baseline,candidate],[baseline,{...candidate,digest},rollback],
    [baseline,{...candidate,guarded:false},rollback],[baseline,candidate,{...rollback,success:24}],
    [baseline,candidate,{...rollback,digest:candidate.digest}],[candidate,baseline,rollback]]){
    expect(validateCode(profile,[{...input,receipts}],digest)).toBeNull();
  }
  for(const field of ["baseHash","sourceHash","patchHash","rollbackHash"])
    expect(validateCode(profile,[{...input,[field]:"f".repeat(64)}],digest)).toBeNull();
  expect(validateCode("burst-room",[input],digest)).toBeNull();
  expect(validateCode(profile,[input,input],digest)).toBeNull();
});

it("binds review to the exact source change, rollback plan and receipt data",()=>{
  const proof=validateCode(profile,[input],digest)!;
  expect(currentPatch(profile,proof,proof.code.id)).toBe(true);
  expect(currentPatch(profile,proof)).toBe(false);
  expect(currentPatch(profile,{...proof,before:0},proof.code.id)).toBe(false);
  for(const change of [{plan:["deploy"]},{patch:"edited"},{rollback:"edited"},{receipts:[]},{baseHash:"stale"}]){
    expect(currentPatch(profile,{...proof,code:{...proof.code,...change}},proof.code.id)).toBe(false);
  }
});

const url=process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("routes automatic detections through the code queue and requires scoped human review without rollout",async()=>{
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_scope_test");
  vi.stubEnv("AURORA_CODE_LAB","1");
  vi.stubEnv("AURORA_BRIEF_MODEL","0");
  const db=new PrismaClient({datasourceUrl:url});
  const {app,tokenFor}=await buildTestApp(a=>registerFleet(a,db));
  const admin=await tokenFor("ADMINISTRATOR"),tech=await tokenFor("IT_TECHNICIAN");
  const hotelId=randomUUID();
  const now=new Date();
  const journey={profile:"default",at:+now,retryEnabled:true,paths:[{id:"cast",holds:3,timedOut:0,unconfirmed:0,
    confirmed:10,slow:0,failed:5,pending:0,recovered:0,retried:1,restored:1,p95:32}]};
  try{
    await db.fleetHotel.create({data:{id:hotelId,name:"Test",region:"QA",received:now,keyHash:"a".repeat(64),healthReport:{journeys:journey}}});
    for(const n of [1,2])await db.journeyHour.create({data:{hotelId,hour:new Date(+now-n*3600000),run:randomUUID(),service:"cast",
      simulated:false,confirmed:22,failed:3,slow:1,recovered:0,unconfirmed:0,timedOut:0}});
    expect(await scan(db,now)).toBe(1);
    const screen=(token:string)=>app.inject({method:"GET",url:"/api/fleet/improvements",headers:bearer(token)});
    const live=(await screen(admin.token)).json();
    expect(live.coverage.eligible).toBe(1);
    expect(live.coverage.scanAt).toBeTruthy();
    expect((await screen(tech.token)).json().coverage).toBeUndefined();
    await db.fleetHotel.update({where:{id:hotelId},data:{healthSimulated:true}});
    expect((await screen(admin.token)).json().coverage).toMatchObject({eligible:0,simulated:1});
    await db.fleetHotel.update({where:{id:hotelId},data:{healthSimulated:false,received:new Date(+now-360000)}});
    expect((await screen(admin.token)).json().coverage).toMatchObject({eligible:0,simulated:0});
    await db.fleetHotel.update({where:{id:hotelId},data:{received:now}});
    expect(await claim(db,now)).toBeNull();
    const batch=await claim(db,now,true);
    expect(batch?.rows[0].risk).toBe(true);
    expect((await screen(admin.token)).json().coverage.workerAt).toBe(now.toISOString());
    expect(await finish(db,batch!.lease,[input])).toEqual({tested:1,passed:1});
    const id=batch!.rows[0].id;
    const decide=(token:string,patchId?:string)=>app.inject({method:"POST",url:"/api/fleet/improvements/"+id+"/decision",
      headers:bearer(token),payload:{decision:"approved",reason:"Lab verification only",patchId}});
    const row=await db.fleetImprovement.findUniqueOrThrow({where:{id}});
    const {code}=row.results as {code:{id:string}};
    expect((await decide(tech.token,code.id)).statusCode).toBe(403);
    expect((await decide(admin.token)).statusCode).toBe(409);
    expect((await decide(admin.token,"0".repeat(64))).statusCode).toBe(409);
    await db.fleetImprovement.update({where:{id},data:{created:new Date(+now-90000000)}});
    expect((await decide(admin.token,code.id)).statusCode).toBe(409);
    await db.fleetImprovement.update({where:{id},data:{created:now}});
    expect((await decide(admin.token,code.id)).statusCode).toBe(200);
    expect((await decide(admin.token,code.id)).statusCode).toBe(409);
    expect(await db.fleetTask.count({where:{hotelId}})).toBe(0);
    expect(await db.auditEvent.count({where:{target:id,route:"/fleet/improvements/approved"}})).toBe(1);
  }finally{
    await db.fleetHotel.deleteMany({where:{id:hotelId}});
    await app.close();await db.$disconnect();
  }
},30000);
