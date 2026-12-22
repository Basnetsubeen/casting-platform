import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect,it,vi } from "vitest";
import { dispatch,enqueue } from "../src/fleet/notifications.js";
import { policy,sweep } from "../src/fleet/automation.js";
import { registerFleet } from "../src/fleet/routes.js";
import { execute } from "../src/fleet/execute.js";
import { operation } from "../src/fleet/commands.js";
import { bearer,buildTestApp } from "./helpers.js";
import { ProbeHealth } from "../src/iptv/health.js";

const settings={enabled:true,threshold:90,urgent:60,delay:5,cooldown:10,limit:2,services:["feeds"]};
it("allows only bounded repairs and keeps internal jobs out of the manual endpoint",async()=>{
  for(const patch of [{urgent:95},{cooldown:1},{limit:4},{delay:0},{services:["nftables"]},{services:["feeds","feeds"]}])
    expect(policy.safeParse({...settings,...patch}).success).toBe(false);
  const job={id:randomUUID(),hotelId:"local",actor:"admin",expires:new Date(Date.now()+60000).toISOString(),
    payload:{kind:"repair",service:"feeds",version:1,incident:"test",simulated:true}};
  expect(operation.safeParse(job.payload).success).toBe(false);
  const receipt=vi.fn().mockResolvedValueOnce({count:1}).mockResolvedValue({count:0});
  const db={fleetTask:{createMany:receipt,update:async()=>{}}} as unknown as PrismaClient;
  const handler=vi.fn(async()=>true);
  expect(await execute(db,"local",job,vi.fn(),undefined,handler)).toMatchObject({state:"completed"});
  await expect(execute(db,"local",job,vi.fn(),undefined,handler)).rejects.toThrow();
  expect(handler).toHaveBeenCalledTimes(1);
  expect(handler).toHaveBeenCalledWith(expect.objectContaining({service:"feeds"}));
});
it("restores the saved probe targets and detects a failed push",async()=>{
  const push=vi.fn().mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce(undefined);
  const targets={sources:["private-source"],interfaceName:"fixture"};
  const probe=new ProbeHealth({socketPath:"/unused",loadTargets:async()=>targets,pushTargets:push});
  expect(await probe.restoreTargets()).toBe(false);
  expect(await probe.restoreTargets()).toBe(true);
  expect(push).toHaveBeenLastCalledWith(targets);
});
const url=process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("deduplicates alerts, enforces authorization at claim, escalates failures and verifies fresh recovery",async()=>{
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_scope_test");
  const db=new PrismaClient({datasourceUrl:url});
  const {app,tokenFor}=await buildTestApp(a=>registerFleet(a,db));
  const user=await tokenFor("ADMINISTRATOR"),admin=bearer(user.token),viewer=bearer((await tokenFor("VIEWER")).token);
  const path="/api/fleet/automation";
  const hotelId=randomUUID();
  const timestamp=Date.now();
  const save=(version:number,changes:object={},headers=admin)=>app.inject({method:"POST",url:path,headers,
    payload:{version,settings:{...settings,...changes}}});
  try {
    expect((await app.inject({url:path,headers:viewer})).statusCode).toBe(403);
    expect((await save(0,{},viewer)).statusCode).toBe(403);
    expect((await save(0,{limit:0})).statusCode).toBe(400);
    await db.user.create({data:{id:user.user.id,role:"ADMINISTRATOR",username:hotelId,displayName:"fixture",passwordHash:"test"}});
    const response=await app.inject({method:"POST",url:"/api/fleet/hotels",headers:admin,payload:{id:hotelId,name:hotelId,region:"Test"}});
    const key=bearer(response.json().key);
    const command=(target:string,body={})=>app.inject({method:"POST",url:"/api/fleet/report/"+hotelId+target,headers:key,payload:body});
    const signal=(at:number,state="warning",repair=true)=>db.fleetHotel.update({where:{id:hotelId},data:{
      received:new Date(at),healthScore:state==="up"?100:80,forecastKeys:state==="warning"?["feeds"]:[],
      serviceChecks:["feeds:"+state],healthReport:{at,repair,predictions:[{id:"feeds",reason:"Sustained degradation"}]}}});
    const current=()=>db.fleetIncident.findFirstOrThrow({where:{hotelId,service:'feeds'},orderBy:{opened:"desc"}});
    const run=(t=timestamp)=>sweep(db,new Date(t));
    await signal(timestamp);
    expect((await save(0,{threshold:70})).statusCode).toBe(200);
    expect((await save(0)).statusCode).toBe(409);
    await run();
    expect(await db.fleetIncident.count({where:{hotelId}})).toBe(0);
    expect((await save(1)).statusCode).toBe(200);
    await signal(timestamp,"warning",false);await run();
    expect(await current()).toMatchObject({attempts:0,status:"Awaiting local permission"});
    await signal(timestamp);
    await Promise.all([run(),run()]);
    const first=await current();
    const env={FLEET_SMTP_HOST:"smtp.invalid",FLEET_SMTP_FROM:"sender@example.invalid",FLEET_SMTP_PORT:"587",
      FLEET_ALERT_TO:"staff@example.invalid",FLEET_URGENT_TO:"lead@example.invalid"};
    const delivery=vi.fn(async()=>[]);
    await enqueue(db,first.id,false,true);
    await dispatch(db,delivery,env);
    expect(delivery).not.toHaveBeenCalled();
    await enqueue(db,first.id,false,false);
    await Promise.all([dispatch(db,delivery,env),dispatch(db,delivery,env)]);
    expect(delivery).toHaveBeenCalledTimes(1);
    expect(delivery).toHaveBeenCalledWith(expect.objectContaining({recipients:["staff@example.invalid"]}),expect.anything());
    expect(first.attempts).toBe(1);
    expect(await db.fleetIncident.count({where:{hotelId}})).toBe(1);
    expect((await save(2,{enabled:false})).statusCode).toBe(200);
    expect((await command("/next")).statusCode).toBe(204);
    await run();
    expect(await current()).toMatchObject({status:"Repair cancelled"});
    await run(); expect((await current()).status).toBe("Paused");
    expect((await save(3)).statusCode).toBe(200);
    await run();await run();
    expect((await current()).attempts).toBe(1);
    const later=timestamp+610000;
    await signal(later);await run(later);
    expect(await current()).toMatchObject({attempts:2,status:"Repair queued"});
    // Advance the incident clock without advancing the real request clock.
    await signal(Date.now());
    const task=(await command("/next")).json();
    expect(task.payload.kind).toBe("repair");
    expect((await command("/next")).statusCode).toBe(204);
    expect((await command("/result",{id:task.id,state:"failed",outcome:"Unavailable."})).statusCode).toBe(204);
    await run(Date.now());
    expect((await current()).escalated).toBeTruthy();
    await enqueue(db,first.id,true,false);
    const refused=vi.fn(async()=>["lead@example.invalid"]);
    await dispatch(db,refused,env);
    expect(refused).toHaveBeenCalledTimes(1);
    await dispatch(db,delivery,env);
    expect(delivery).toHaveBeenCalledTimes(1);
    await dispatch(db,delivery,env,new Date(Date.now()+181000));
    expect(delivery).toHaveBeenCalledTimes(2);
    expect(delivery).toHaveBeenLastCalledWith(expect.objectContaining({recipients:["lead@example.invalid"]}),expect.anything());
    const ack=(urgent:boolean)=>app.inject({method:"POST",url:path+"/"+first.id+"/ack",headers:admin,payload:{urgent}});
    expect((await ack(false)).statusCode).toBe(409);
    expect((await ack(true)).statusCode).toBe(204);
    await signal(later,"up");await run(later);await run(later+10000);
    expect((await current()).closed).toBeNull();
    // A gap in monitoring must invalidate the old healthy reading.
    await signal(later+200000,"up");await run(later+200000);
    expect((await current()).closed).toBeNull();
    await signal(later+260000,"up");await run(later+260000);
    expect((await current()).status).toBe("Verified healthy");
    await signal(later+700000);await run(later+700000);
    await signal(Date.now());
    await db.user.update({where:{id:user.user.id},data:{active:false}});
    expect((await command("/next")).statusCode).toBe(204);
    await run(later+1100000);
    // Lost reporting is an independent alert, and must not displace the failing feed.
    expect(await db.fleetIncident.count({where:{hotelId,service:"fleet-reporting",closed:null}})).toBe(1);
    expect((await current()).closed).toBeNull();
    expect((await current()).escalated).toBeTruthy();
    expect(await db.auditEvent.count({where:{method:"AUTO",target:{contains:hotelId}}})).toBeGreaterThan(8);
  } finally {
    const ids=await db.fleetIncident.findMany({where:{hotelId},select:{id:true}});
    await db.fleetNotice.deleteMany({where:{incidentId:{in:ids.map(i=>i.id)}}});
    await db.fleetTask.deleteMany({where:{hotelId}});
    await db.fleetIncident.deleteMany({where:{hotelId}});
    await db.fleetPolicy.deleteMany({where:{actorId:user.user.id}});
    await db.fleetHotel.deleteMany({where:{id:hotelId}});
    await db.user.deleteMany({where:{id:user.user.id}});
    await db.$disconnect();await app.close();
  }
},30000);
