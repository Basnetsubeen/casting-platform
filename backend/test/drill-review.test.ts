import {readFileSync} from "node:fs";
import {expect,it,vi} from "vitest";
import {PrismaClient} from "@prisma/client";
import {attachDrill} from "../src/fleet/drill-review.js";
import {registerFleet} from "../src/fleet/routes.js";
import {buildTestApp,bearer} from "./helpers.js";

// Opt in with a dedicated empty database and copies of *synthetic* reviews.
// Both decisions are exercised on each of the actual proposals in separate runs.
const url=process.env.DRILL_TEST_URL,dir=process.env.DRILL_TEST_DIR;
it.skipIf(!url||!dir)("binds four local decisions to the exact tested patches and evidence, without rollout",async()=>{
  const u=new URL(url!);
  expect([u.hostname,u.pathname]).toEqual(["127.0.0.1","/aurora_review_test"]);
  const db=new PrismaClient({datasourceUrl:url});
  expect(await db.fleetImprovement.count()).toBe(0);
  const originals=JSON.parse(readFileSync(dir+"/original.json","utf8"));
  const {targets,raw}=JSON.parse(readFileSync(dir+"/input.json","utf8"));
  vi.stubEnv("AURORA_CODE_LAB","1");
  const {app,tokenFor}=await buildTestApp(a=>registerFleet(a,db));
  const admin=await tokenFor("ADMINISTRATOR"),tech=await tokenFor("IT_TECHNICIAN");
  const root="/api/fleet/improvements";
  const view=async(token:string)=>(await app.inject({method:"GET",url:root,headers:bearer(token)})).json();
  const decide=async(id:string,decision:string,patchId:string,drillId?:string,token=admin.token,reason="Isolated verification only")=>
    (await app.inject({method:"POST",url:root+"/"+id+"/decision",headers:bearer(token),payload:{patchId,drillId,decision,reason}})).statusCode;
  try{
    for(const decision of ["approved","rejected"]){
      await db.fleetImprovement.createMany({data:originals.map((r:any)=>({...r,created:new Date(),updated:new Date()}))});
      const packet=JSON.parse(raw);
      // Shift only the fixture clock when replaying archived lab evidence.
      for(const row of packet.reviews)row.created=new Date().toISOString();
      const text=JSON.stringify(packet);
      expect(await attachDrill(db,text,targets)).toHaveLength(4);
      const wrong=structuredClone(targets);
      wrong.find((t:any)=>t.profile==="early-room").patchId="0".repeat(64);
      await expect(attachDrill(db,text,wrong,true)).rejects.toThrow();
      packet.matrix.find((m:any)=>m.mode==="slow").after.confirmed=0;
      await expect(attachDrill(db,JSON.stringify(packet),targets,true)).rejects.toThrow();
      expect(await db.auditEvent.count({where:{route:"/fleet/improvements/evidence-attached"}})).toBe(0);
      const attached=await attachDrill(db,text,targets,true);
      await expect(attachDrill(db,text,targets,true)).rejects.toThrow();
      const old=targets.find((t:any)=>t.profile==="early-room");
      expect(await decide(old.id,decision,old.patchId)).toBe(409);
      const list=await view(admin.token);
      expect(list.rows.filter((r:any)=>r.state==="superseded")).toHaveLength(1);
      expect((await view(tech.token)).rows).toHaveLength(0);
      for(const item of attached){
        const {id,patchId,drillId}=item;
        const r=list.rows.find((row:any)=>row.id===id);
        expect(r.valid).toBe(true);
        expect(r.results.drill.patchId).toBe(patchId);
        expect(r.results.code.rollback).toContain("experience.ts");
        expect(r.results.code.plan).toHaveLength(4);
        expect(await decide(id,decision,patchId,drillId,tech.token)).toBe(403);
        expect(await decide(id,decision,patchId,drillId,admin.token,"short")).toBe(400);
        expect(await decide(id,decision,patchId)).toBe(409);
        expect(await decide(id,decision,patchId,"0".repeat(64))).toBe(409);
        if(decision==="approved"){
          expect(await decide(id,decision,old.patchId,drillId)).toBe(409);
          const bad=structuredClone(r.results);
          bad.drill.cases[0].after.confirmed=1;
          await db.fleetImprovement.update({where:{id},data:{results:bad}});
          expect(await decide(id,decision,patchId,drillId)).toBe(409);
          await db.fleetImprovement.update({where:{id},data:{results:r.results}});
        }
        const race=await Promise.all([decide(id,decision,patchId,drillId),decide(id,decision,patchId,drillId)]);
        expect(race.sort()).toEqual([200,409]);
        expect(await db.auditEvent.count({where:{target:id,route:"/fleet/improvements/"+decision}})).toBe(1);
        expect(await db.fleetImprovement.findUnique({where:{id}})).toMatchObject({state:decision,reason:"Isolated verification only"});
      }
      expect(await db.fleetTask.count()).toBe(0);
      await db.fleetImprovement.deleteMany({where:{id:{in:[...originals,...attached].map(r=>r.id)}}});
      await db.auditEvent.deleteMany({where:{target:{in:[...originals,...attached].map(r=>r.id)}}});
    }
  }finally{await app.close();await db.$disconnect();vi.unstubAllEnvs();}
},60000);
