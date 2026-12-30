import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerFleet } from "../src/fleet/routes.js";
import { images, patchWindows, receiveWindows, type Evidence } from "../src/fleet/image-report.js";
import { summarize } from "../src/fleet/image-security.js";
import { bearer, buildTestApp } from "./helpers.js";

const seconds = () => Math.floor(Date.now()/1000);
const source = "sha256:"+"a".repeat(64), replacement = "sha256:"+"b".repeat(64);
const good: Evidence[number] = {
  image:replacement, names:["template · pms-v2"], state:"clear",
  scanned:seconds(),database:seconds()-3600, unsupported:false,
  counts:{CRITICAL:0,HIGH:0,UNKNOWN:0,MEDIUM:2,LOW:3},findings:[],
};
const bad: Evidence[number] = {
  ...good,image:source,names:["template · pms","profile · guest-pms"],state:"review",
  counts:{...good.counts!,CRITICAL:2,HIGH:1},findings:["CVE-test · sample · 1.2"],
};
it("bounds the evidence and fails closed on inconsistent, incomplete and stale scans",()=>{
  expect(images.safeParse([good,good]).success).toBe(false);
  expect(images.safeParse([{...bad,error:"private"}]).success).toBe(false);
  expect(images.safeParse([{...good,names:bad.names},bad]).success).toBe(false);
  expect(summarize([good,bad],Date.now())).toMatchObject({total:2,clear:1,critical:2,high:1});
  for (const update of [{counts:null},{state:"failed" as const},{scanned:seconds()-86400},
    {database:seconds()-259201},{scanned:seconds()+60},{unsupported:true},{counts:bad.counts}]) {
    expect(summarize([{...good,...update}],Date.now()).clear).toBe(0);
  }
  receiveWindows("malformed");
  expect(patchWindows()).toEqual([]);
});
const url=process.env.FLEET_SCOPE_TEST_URL;
describe.skipIf(!url)("Fleet container security",()=>{
  const db=url?new PrismaClient({datasourceUrl:url}):null!;
  const tag="image"+randomUUID().slice(0,8), site=tag+"a", other=tag+"b";
  const key=randomBytes(32).toString("hex"), key2=randomBytes(32).toString("hex");
  const path="/api/fleet/admin-centre";
  let ctx:Awaited<ReturnType<typeof buildTestApp>>, author:string, reviewer:string, viewer:string;
  let captured=Date.now()-1500;
  const heartbeat=(rows:unknown,hotel=site,secret=key)=>{
    captured=Math.max(captured+1,Date.now());
    return ctx.app.inject({url:"/api/fleet/report/"+hotel,method:"POST",headers:bearer(secret),
      payload:{version:1,captured:new Date(captured).toISOString(),rooms:[],devices:[],controls:[],images:rows}});
  };
  const list=(token=author,state="all",q=tag)=>ctx.app.inject({
    url:path+"/images?q="+encodeURIComponent(q)+"&state="+state,headers:bearer(token),
  });
  const post=(route:string,payload:object,token=author)=>ctx.app.inject({
    method:"POST",url:path+route,headers:bearer(token),payload,
  });
  const plan=(updates={})=>post("/reviews",{reason:"Resolve PMS findings",change:{
    kind:"patch",source,replacement,site,starts:new Date(Date.now()+3600000).toISOString(),minutes:60,...updates,
  }});
  const decide=(id:string,token=reviewer,decision="approve")=>post("/reviews/"+id,{decision,note:"Review evidence"},token);
  beforeAll(async()=>{
    expect(new URL(url!).hostname).toBe("127.0.0.1");
    expect(new URL(url!).pathname).toBe("/fleet_scope_test");
    ctx=await buildTestApp(a=>registerFleet(a,db));
    const admins=await Promise.all([ctx.tokenFor("ADMINISTRATOR"),ctx.tokenFor("ADMINISTRATOR")]);
    [author,reviewer]=admins.map(a=>a.token);
    viewer=(await ctx.tokenFor("IT_TECHNICIAN")).token;
    for(const {user:u} of admins) await db.user.create({data:{
      id:u.id,username:tag+u.username,role:u.role,passwordHash:u.passwordHash,mfaSecret:"test",displayName:tag,
    }});
    for(const [id,secret] of [[site,key],[other,key2]])await db.fleetHotel.create({data:{
      id,name:id,region:tag,keyHash:createHash("sha256").update(secret).digest("hex"),
    }});
  });
  afterAll(async()=>{
    await db.fleetReview.deleteMany({where:{target:site}});
    await db.fleetHotel.deleteMany({where:{id:{in:[site,other]}}});
    await db.user.deleteMany({where:{displayName:tag}});
    await db.auditEvent.deleteMany({where:{target:{contains:tag}}});
    await ctx.app.close();
    await db.$disconnect();
  });
  it("authenticates evidence, isolates hotels and excludes unverified hotels from coverage",async()=>{
    expect((await list(viewer)).statusCode).toBe(403);
    expect((await heartbeat([good],other)).statusCode).toBe(401);
    expect((await heartbeat([bad,bad])).statusCode).toBe(400);
    expect((await heartbeat([bad,good])).headers["x-fleet-images"]).toBe("1");
    const result=await list();
    expect(result.json().totals).toMatchObject({hotels:2,unknown:1,critical:2,high:1,passing:1,images:2});
    expect(result.body).not.toContain("keyHash");
    expect(result.json().rows[0].score).toBe(50);
    expect((await list(author,"attention","CVE-test")).json().rows.some((r:any)=>r.id===site)).toBe(true);
    await heartbeat(null);
    const unavailable=(await list(author,"unknown",site)).json().rows[0];
    expect(unavailable.score).toBeNull();
    expect(unavailable.images[0].findings).toEqual(bad.findings);
    expect((await plan()).statusCode).toBe(409);
    await heartbeat([bad,good]);
    await heartbeat([],other,key2);
    expect((await list(author,"unknown")).json().total).toBe(1);
    await db.fleetImageSnapshot.update({where:{hotelId:site},data:{reported:new Date(Date.now()-181000)}});
    expect((await list()).json().totals.unknown).toBe(2);
    expect((await plan()).statusCode).toBe(409);
  });
  it("enforces a distinct reviewer and rechecks the exact reviewed evidence",async()=>{
    await heartbeat([bad,good]);
    expect((await plan({starts:new Date(0).toISOString()})).statusCode).toBe(409);
    expect((await plan({replacement:source})).statusCode).toBe(409);
    const {id}=(await plan()).json();
    expect((await plan()).statusCode).toBe(409);
    expect((await decide(id,author)).statusCode).toBe(409);
    expect((await decide(id,viewer)).statusCode).toBe(403);
    await heartbeat([{...bad,names:["profile · other"]},good]);
    expect((await decide(id)).statusCode).toBe(409);
    expect((await decide(id,reviewer,"reject")).json().state).toBe("rejected");
    expect(await db.fleetPatch.count({where:{hotelId:site}})).toBe(0);
  });
  it("delivers only approved windows, reports overdue work and verifies fresh replacement evidence",async()=>{
    await heartbeat([bad,good]);
    const {id}=(await plan()).json();
    expect((await heartbeat([bad,good])).headers["x-fleet-patches"]).toBeUndefined();
    expect((await decide(id)).json().state).toBe("approved");
    expect((await decide(id)).statusCode).toBe(409);
    expect((await plan()).statusCode).toBe(409);
    expect((await list(author,"scheduled")).json().total).toBe(1);
    expect((await heartbeat([good],other,key2)).headers["x-fleet-patches"]).toBeUndefined();
    const header=(await heartbeat([bad,good])).headers["x-fleet-patches"];
    receiveWindows(String(header));
    expect(patchWindows()).toMatchObject([{id,source,replacement}]);
    await db.fleetPatch.update({where:{id},data:{starts:new Date(Date.now()-60000)}});
    expect((await list(author,"due")).json().total).toBe(1);
    await db.fleetPatch.update({where:{id},data:{ends:new Date(Date.now()-5000)}});
    await heartbeat(null);
    await heartbeat([good]);
    const updated={...good,names:[...good.names,"profile · guest-pms"]};
    await heartbeat([{...updated,scanned:seconds()-120}]);
    expect((await list(author,"overdue")).json().total).toBe(1);
    expect((await heartbeat([{...updated,scanned:seconds()}])).headers["x-fleet-patches"]).toBeUndefined();
    expect((await list(author,"history")).json().rows[0]).toMatchObject({score:100,patches:[{id,state:"verified"}]});
    expect(await db.auditEvent.count({where:{target:{contains:id},route:"/fleet/admin/patch/verified"}})).toBe(1);
    expect(await db.fleetTask.count({where:{hotelId:site}})).toBe(0);
  });
  it("cancels once and invalidates windows when hotel placement changes",async()=>{
    await heartbeat([bad,good]);
    const {id}=(await plan()).json();
    await decide(id);
    const cancel="/images/"+id+"/cancel",note={note:"Maintenance deferred"};
    expect((await post(cancel,note,viewer)).statusCode).toBe(403);
    expect((await post(cancel,note)).json().state).toBe("cancelled");
    expect((await post(cancel,note)).statusCode).toBe(409);
    const next=(await plan()).json().id;
    await decide(next);
    await db.fleetHotel.update({where:{id:site},data:{accessRevision:{increment:1}}});
    expect((await heartbeat([bad,good])).headers["x-fleet-patches"]).toBeUndefined();
    expect((await db.fleetPatch.findUniqueOrThrow({where:{id:next}})).state).toBe("invalidated");
  });
});
