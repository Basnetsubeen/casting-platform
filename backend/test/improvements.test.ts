import { PrismaClient } from "@prisma/client";
import { randomUUID,createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect,it,vi,afterEach } from "vitest";
import { Experience } from "../src/alerts/experience.js";
import { scan,claim,finish,validateLab,selectProfiles,triage } from "../src/fleet/improvements.js";
import { registerFleet } from "../src/fleet/routes.js";
import { buildTestApp,bearer } from "./helpers.js";

const snapshot=()=>({services:[],conditions:[],skipped:[],events:[],recovery:"active" as const});
const now=Date.now();
const evidence={failed:8,completed:81,timeouts:5,recovered:2,hours:4,holds:3};
const path={id:"wifi",holds:3,timedOut:3,unconfirmed:3,confirmed:8,slow:0,failed:2,pending:0,recovered:1,retried:1,restored:1,p95:23};
const journey={at:now,paths:[path],profile:"default",retryEnabled:true};
const sample={...evidence,failedHours:2,timeoutHours:2,hotelId:"one",revision:0,service:"wifi",journey};
const digest=createHash("sha256").update(readFileSync("src/alerts/experience.ts")).digest("hex");
const receipts=(profile="burst-wifi")=>["baseline","candidate"].map((role,i)=>({
  role,profile,digest,success:i?24:12,calls:i?24:12,blocked:0,failures:1,parallel:1}));
afterEach(()=>vi.unstubAllEnvs());
it("isolates the new cooldown by path and reports only eligible holds for 15 minutes",async()=>{
  let at=now;
  const x=new Experience(()=>at,()=>true,undefined,false,"burst-wifi");
  const yes=async()=>true;
  for(const id of ["wifi","cast"] as const)expect(await x.retry(id,yes)).toBe(true);
  at+=11000;expect(await x.retry("cast",yes)).toBe(false);
  at+=5000;expect(await x.retry("wifi",yes)).toBe(true);
  expect(await x.retry("cast",yes)).toBe(false);
  x.report(snapshot());
  expect(x.fleet([])?.paths.find(r=>r.id==="cast")?.holds).toBe(1);
  at+=900000;x.report(snapshot());
  expect(x.fleet([])?.paths.find(r=>r.id==="cast")?.holds).toBe(0);
});
it("requires fresh live evidence, matching recurrence, enabled recovery and a supported baseline",()=>{
  expect(selectProfiles(sample,now)).toEqual(["burst-wifi","early-wifi"]);
  for(const patch of [{at:now-200000},{retryEnabled:false},{simulated:true},{profile:undefined},{profile:"burst-iptv"}])
    expect(selectProfiles({...sample,journey:{...journey,...patch}},now)).toEqual([]);
  expect(selectProfiles({...sample,timeoutHours:1,failedHours:1},now)).toEqual([]);
});
it("fails closed on missing or inconsistent lab evidence and unsafe outcomes",()=>{
  const [b,c]=receipts();
  for(const patch of [{success:0},{digest:"0".repeat(64)},{parallel:2},{role:"baseline"},{profile:"early-wifi"},{blocked:1},{calls:25}]){
    expect(validateLab("burst-wifi",[b,{...c,...patch}],digest)).toBeNull();
  }
  expect(validateLab("burst-wifi",[c],digest)).toBeNull();
});
it("constrains the model to vetted checks and never sends hotel text or counts",async()=>{
  vi.stubEnv("AURORA_BRIEF_MODEL","1");
  const request=vi.fn(async(_url:unknown,init?:RequestInit)=>{
    expect(String(init?.body)).not.toMatch(/completed|private|hotelId/);
    return Response.json({response:JSON.stringify({index:1})});
  });
  expect((await triage("early-wifi",{...evidence,hotelId:"private"} as any,request)).model).toBe("Gemma 3");
  expect((await triage("early-wifi",evidence,async()=>Response.json({response:'{"index":9}'}))).model).toBe("rules");
});

const url=process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("queues real evidence once, leases exclusively and restricts reviews, stale results and hotel scope",async()=>{
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_scope_test");
  vi.stubEnv("AURORA_BRIEF_MODEL","0");
  const db=new PrismaClient({datasourceUrl:url});
  const {app,store,tokenFor}=await buildTestApp(a=>registerFleet(a,db));
  const admin=await tokenFor("ADMINISTRATOR"),tech=await tokenFor("IT_TECHNICIAN"),viewer=await tokenFor("VIEWER");
  const sites=["qa-"+randomUUID(),"qa-"+randomUUID()];
  await store.update(tech.user.id,{fleetSites:[sites[0]]});
  const call=(u:typeof admin,endpoint="",payload?:object)=>app.inject({method:payload?"POST":"GET",headers:bearer(u.token),url:"/api/fleet/improvements"+endpoint,payload});
  const verdict={decision:"approved",reason:"Checked both appliance logs"};
  try{
    for(const id of sites){
      await db.fleetHotel.create({data:{id,name:id,region:"Lab",received:new Date(now),keyHash:"a".repeat(64),healthReport:{journeys:journey}}});
      for(const n of [1,2])await db.journeyHour.create({data:{hotelId:id,hour:new Date(now-n*3600000),run:randomUUID(),service:"wifi",
        simulated:false,confirmed:100,failed:4,slow:2,recovered:1,unconfirmed:2,timedOut:2}});
    }
    for(const n of [1,2]){
      const hour=new Date(now-n*3600000);
      for(const id of sites)await db.journeyHour.create({data:{hotelId:id,hour,run:randomUUID(),service:"iptv",
        simulated:id===sites[1],confirmed:5,failed:1,slow:0,recovered:0,unconfirmed:0,timedOut:0}});
    }
    expect((await call(tech,"/scan",{lab:false})).statusCode).toBe(403);
    expect((await call(viewer)).statusCode).toBe(403);
    const counts=await Promise.all([scan(db),scan(db)]);
    expect(counts[0]+counts[1]).toBe(4);
    const listed=(await call(tech)).json();
    expect(listed.total).toBe(2);
    expect(listed.rows[0].evidence.sharedHours).toBe(2);
    expect(listed.rows[0].cause).toContain("shared connectivity");
    const second=(await call(admin)).json().rows.filter((r:any)=>r.hotelId===sites[1]);
    expect(second.map((r:any)=>r.evidence.sharedHours)).toEqual([0,0]);
    expect(JSON.stringify(listed)).not.toContain(sites[1]);
    const id=listed.rows.find((r:any)=>r.setting.endsWith("burst-wifi")).id;
    const route="/"+id+"/decision";
    expect((await call(admin,route,verdict)).statusCode).toBe(409);
    const leases=await Promise.all([claim(db),claim(db)]);
    expect(leases.filter(Boolean)).toHaveLength(1);
    const lease=leases.find(Boolean)!.lease;
    expect((await finish(db,randomUUID(),receipts())).tested).toBe(0);
    expect(await finish(db,lease,receipts())).toEqual({tested:4,passed:2});
    expect((await finish(db,lease,receipts())).tested).toBe(0);
    expect((await call(tech,route,verdict)).statusCode).toBe(403);
    const bad=listed.rows.find((r:any)=>r.id!==id);
    expect((await call(admin,"/"+bad.id+"/decision",verdict)).statusCode).toBe(409);
    const race=await Promise.all([call(admin,route,verdict),call(admin,route,verdict)]);
    expect(race.map(r=>r.statusCode).sort()).toEqual([200,409]);
    expect(await db.auditEvent.count({where:{target:id,route:"/fleet/improvements/approved",username:admin.user.username}})).toBe(1);
    const other=await db.fleetImprovement.findFirstOrThrow({where:{hotelId:sites[1],state:"review"}});
    await db.fleetHotel.update({where:{id:sites[1]},data:{region:"Changed"}});
    expect((await call(admin,"/"+other.id+"/decision",verdict)).statusCode).toBe(409);
    expect(await db.fleetTask.count({where:{hotelId:{in:sites}}})).toBe(0);
  }finally{
    await db.fleetHotel.deleteMany({where:{id:{in:sites}}});await app.close();await db.$disconnect();
  }
},30000);
