import Fastify from "fastify";
import { expect,it } from "vitest";
import { JourneyMeter, checkQuality, observe, quality } from "../src/alerts/quality.js";
import { AlertEngine,type CheckResult } from "../src/alerts/engine.js";
import { searchQuality,summarize } from "../src/fleet/quality.js";

it("counts outcomes and accepted player events without recording request details",async()=>{
  const app=Fastify();
  const meter=new JourneyMeter();
  observe(app,meter);
  try {
    const post=(url:string,status:number,event="started")=>app.inject({url:url+"?private=test",method:"POST",
      payload:{status,event,private:"private"}});
    for(const url of ["/api/pair","/api/portal/signin","/api/iptv/playback","/api/iptv/watch","/api/tv/room/actions","/api/tablet/actions","/ignored"])
      app.post(url,async(req,r)=>r.code((req.body as {status:number}).status).send());
    await post("/api/pair",201);
    await post("/api/pair",401);
    await post("/api/portal/signin",503);
    await post("/api/tablet/actions",409);
    await post("/api/tv/room/actions",204);
    await post("/api/iptv/watch",200);
    await post("/ignored",200);
    for(const event of ["started","source_error","fallback","unavailable"]) await post("/api/iptv/playback",204,event);
    await post("/api/iptv/playback",403);
    const report=meter.snapshot();
    expect(report.current).toMatchObject({pair:{ok:1,refused:1},wifi:{failed:1},playback:{ok:1,failed:1,refused:0},
      watch:{ok:1},tablet:{refused:1},tv:{ok:1}});
    expect(JSON.stringify(report)).not.toContain("private");
    expect(quality.safeParse({...report,token:"private"}).success).toBe(false);
    expect(quality.safeParse({...report,host:{release:"private"}}).success).toBe(false);
  } finally {await app.close();}
});
it("keeps independent windows and avoids alerts on rejected credentials, missing checks and repeated polls",()=>{
  let now=1700000000000;
  const meter=new JourneyMeter(()=>now);
  const engine=new AlertEngine();
  const check=(at:number)=>{
    const result:CheckResult={conditions:[],skipped:[]};
    checkQuality(result,meter.snapshot({slot:"B",release:"1.2.3",confirmed:true,diskFree:4,memoryFree:null,uptime:60}),at,meter);
    return engine.step(result,[],new Date(now));
  };
  for(let i=0;i<10;i++){meter.record("wifi",401);meter.record("tv",200,i<3?2100:1);}
  expect(check(1)).toEqual([]);
  expect(check(1)).toEqual([]);
  now+=1000;
  meter.record("tv",200);
  expect(check(2)).toMatchObject([{condition:{key:"journey:tv"}},{condition:{key:"capacity:diskFree",severity:"critical"}}]);
  now+=900000;
  expect(meter.snapshot().previous.tv.ok).toBe(11);
  expect(meter.snapshot().current.tv.ok).toBe(0);
  now+=900000;
  expect(meter.snapshot().previous.tv.ok).toBe(0);
});
it("ranks faults, respects release filters, excludes stale data and shows unconfirmed boots",()=>{
  const now=Date.now();
  const meter=new JourneyMeter(()=>now);
  const filters=searchQuality.parse({filter:"risk"});
  const sample=meter.snapshot({slot:"A",confirmed:false,release:"2.0.0",uptime:5,diskFree:9,memoryFree:90});
  const row={id:"a",brand:null,region:"",name:"A",received:new Date(now),sample};
  const rows=[row,{...row,id:"b",sample:{...sample,at:now-190000}}];
  expect(summarize(rows,filters,now)).toMatchObject({complete:2,reporting:1,risk:1,trial:1,capacity:1,total:1,rows:[{id:"a"}]});
  const mixed=[row,{...row,id:"demo",sample:{...sample,simulated:true}}];
  const live=summarize(mixed,{...filters,filter:"live"},now);
  expect(live.total).toBe(1);
  expect(live.rows[0].id).toBe("a");
  expect(live.cohorts).toHaveLength(2);
  expect(live.cohorts.every(g=>g.hotels===1)).toBe(true);
  expect(summarize(rows,{...filters,release:"1.0.0"},now).total).toBe(0);
});
