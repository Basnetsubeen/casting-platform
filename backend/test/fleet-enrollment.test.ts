import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { execFile,execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve,join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { registerBrief } from "../src/operations-brief.js";
import { requirePermission } from "../src/auth.js";
import { registerFleet } from "../src/fleet/routes.js";
import { reportListener } from "../src/fleet/transport.js";
import { bearer, buildTestApp } from "./helpers.js";

const url=process.env.CLAIM_TEST_URL;
const mac="02:00:00:00:01:01";
const hash=(key:string)=>createHash("sha256").update(key).digest("hex");
it.skipIf(!url)("pairs a port once over the appliance TLS listener and accepts the new reporter only",async()=>{
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/claim_test");
  const db=new PrismaClient({datasourceUrl:url});
  const {app,tokenFor,store}=await buildTestApp(a=>{
    registerFleet(a,db);
    registerBrief(a,db,false,requirePermission("system.view"));
  });
  const admin=bearer((await tokenFor("ADMINISTRATOR")).token), tech=bearer((await tokenFor("IT_TECHNICIAN")).token);
  const dir=mkdtempSync(join(tmpdir(),"enroll-test-"));
  writeFileSync(join(dir,"tls.conf"),"[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\n");
  execFileSync(process.platform==="darwin" ? "/usr/bin/openssl" : "openssl",
    ["req","-new","-x509","-newkey","rsa:3072","-nodes","-keyout","key","-out","cert","-config","tls.conf","-days","1"],{cwd:dir,stdio:"pipe"});
  const listener=reportListener(app,readFileSync(join(dir,"cert")),readFileSync(join(dir,"key")));
  try {
    expect(await db.fleetHotel.count()).toBe(0);
    const old=randomBytes(32).toString("hex");
    await db.fleetHotel.createMany({data:["aa","bb","cc"].map(id=>({id,region:"Lab",name:id,keyHash:hash(old)}))});
    const path="/api/fleet/hotels/";
    const issue=(id="aa",payload:object={mac},headers=admin)=>app.inject({method:"POST",url:path+id+"/enrollment",headers,payload});
    const claim=(code:string,addr=mac,id="aa")=>app.inject({method:"POST",url:"/api/fleet/report/"+id+"/claim",
      headers:bearer(code),payload:{mac:addr,keyHash:hash("test")}});
    expect((await issue("aa",{mac},tech)).statusCode).toBe(403);
    expect((await issue("aa",{mac:"ff:ff:ff:ff:ff:ff"})).statusCode).toBe(400);
    const first=(await issue()).json();
    expect(first.code).toHaveLength(48);
    expect((await issue("bb")).statusCode).toBe(409);
    expect((await claim(first.code,"02:00:00:00:01:02")).statusCode).toBe(401);
    expect((await claim(first.code,mac,"bb")).statusCode).toBe(401);
    await db.gatewayEnrollment.update({where:{hotelId:"aa"},data:{expires:new Date(0)}});
    expect((await claim(first.code)).statusCode).toBe(401);
    const transfer=(await issue()).json();
    await db.fleetHotel.update({where:{id:"aa"},data:{region:"New"}});
    expect((await claim(transfer.code)).statusCode).toBe(401);
    const cancel=(await issue()).json();
    await issue("aa",{cancel:true});
    expect((await claim(cancel.code)).statusCode).toBe(401);
    const ticket=(await issue()).json();
    expect((await app.inject({url:path+"aa/enrollment",headers:admin})).body).not.toContain(ticket.code);
    listener.listen(0,"127.0.0.1");
    await once(listener,"listening");
    const address=listener.address();
    if (!address || typeof address==="string") throw Error();
    const key=randomBytes(32).toString("hex");
    // Exercise the actual OS client code with a disposable HTTPS origin.
    const script=resolve("../os-image/live-build-config/config/includes.chroot/usr/local/sbin/aurora-enroll");
    await promisify(execFile)(process.execPath,["--input-type=module","-e",`
      import {pair,target,settings,environmentPath} from ${JSON.stringify(script)};
      import {readFileSync,writeFileSync,symlinkSync,realpathSync,renameSync,lstatSync} from "node:fs";
      import {resolve} from "node:path";
      import assert from "node:assert/strict";
      const folder=realpathSync("."), persisted=resolve(folder,"platform.env");
      writeFileSync(persisted,"before");
      symlinkSync(persisted,resolve(folder,".env"));
      assert.throws(()=>environmentPath(folder));
      const file=environmentPath(folder,persisted);
      writeFileSync(file+".enrolling","after");
      renameSync(file+".enrolling",file);
      assert.ok(lstatSync(".env").isSymbolicLink());
      assert.equal(readFileSync(".env","utf8"),"after");
      const {origin,key,code,mac}=process.env;
      const text=settings("OTHER=keep\\nFLEET_SHELL_ENABLED=1\\nFLEET_REPORT_KEY=\\n",origin,"aa",key,true);
      assert.match(text,/OTHER=keep/);
      assert.match(text,/FLEET_CONSOLE_ENABLED=1/);
      assert.match(text,/FLEET_SHELL_ENABLED=0/);
      assert.throws(()=>settings(text,origin,"aa",key,false));
      assert.throws(()=>target("http://bad.invalid","aa",mac));
      await pair(target(origin,"aa",mac),mac,code,key,{ca:readFileSync("cert")});
    `],{cwd:dir,env:{key,code:ticket.code,mac,origin:"https://127.0.0.1:"+address.port}});
    expect((await claim(ticket.code)).statusCode).toBe(401);
    expect((await db.gatewayEnrollment.findUniqueOrThrow({where:{hotelId:"aa"}})).codeHash).toBeNull();
    const report=(token:string)=>app.inject({url:"/api/fleet/report/aa",method:"POST",headers:bearer(token),
      payload:{version:1,captured:new Date().toISOString(),rooms:[],devices:[],controls:[]}});
    expect((await report(old)).statusCode).toBe(401);
    expect((await report(key)).statusCode).toBeLessThan(300);
    expect((await issue()).statusCode).toBe(409);
    const ticket2=(await issue("bb",{mac:"02:00:00:00:01:02"})).json();
    const race=()=>claim(ticket2.code,"02:00:00:00:01:02","bb");
    expect((await Promise.all([race(),race()])).map(r=>r.statusCode).sort()).toEqual([200,401]);
    await app.inject({method:"POST",url:path+"aa/revoke",headers:admin,payload:{}});
    expect(await db.gatewayEnrollment.count({where:{hotelId:"aa"}})).toBe(0);
    const events=await db.auditEvent.findMany({where:{route:"/api/fleet/report/:id/claim"}});
    expect(events).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain(ticket.code);

    const at=new Date(Date.now()-2000);
    const values=[8,6,4,3,1,2,10,50,2];
    await db.hotelSample.create({data:{at,values}});
    await db.fleetSample.createMany({data:["bb","cc"].map(hotelId=>({
      hotelId,hour:at,at,simulated:false,values:[99,0,...values],
    }))});
    for (const [hotelId,confirmed] of [["bb",31],["cc",852]] as const){
      for (let i=1;i<=2;i++){
        await db.journeyHour.create({data:{hotelId,hour:new Date(+at-i*3600000),service:"cast",
          run:randomBytes(16).toString("hex"),simulated:false,confirmed,failed:1,slow:0,recovered:0,unconfirmed:0}});
      }
    }
    const viewer=await tokenFor("VIEWER");
    await store.update(viewer.user.id,{fleetSites:["bb"]});
    const read=(fleet:boolean,payload:object,headers=admin)=>app.inject({method:"POST",
      url:fleet?"/api/fleet/brief":"/api/ops/brief",payload:{focus:"report",days:1,...payload},headers});
    expect((await read(true,{site:"cc"},bearer(viewer.token))).statusCode).toBe(404);
    const brief=(await read(true,{},bearer(viewer.token))).json();
    expect(brief.sites).toBe(1);
    expect(brief.journeys).toBeUndefined();
    const site=(await read(true,{site:"bb"},bearer(viewer.token))).json();
    expect(site.journeys).toContain("62 confirmed");
    expect(site.journeys).toContain("2 distinct hours");
    expect(site.journeys).not.toContain("1704 confirmed");
    expect(brief.problems.map((p:{hotel:string})=>p.hotel)).toEqual(["bb","bb"]);
    expect(brief.facts[0]).toMatchObject({average:10,delta:null,coverage:4});
    // The charts show the same figures over time, only for hotels this person may see.
    const filled=(f:{line:(number|null)[]})=>f.line.filter(v=>v!==null);
    await db.fleetSample.updateMany({where:{hotelId:"cc"},data:{values:[99,0,...values.map(v=>v+100)]}});
    const own=(await read(true,{},bearer(viewer.token))).json();
    expect(own.times).toHaveLength(24);
    expect(own.facts[0].line).toHaveLength(24);
    expect(own.facts.map(filled)).toEqual(own.facts.map((f:{average:number|null})=>f.average===null?[]:[f.average]));
    const both=(await read(true,{days:7})).json();
    expect(both.times).toHaveLength(28);
    expect(filled(both.facts[0])).toEqual([60]);
    const local=(await read(false,{focus:"casting"})).json();
    expect(local.facts.map(filled)).toEqual([[1],[2],[1]]);
    expect(local.facts.map((f:{average:number})=>f.average)).toEqual([1,2,1]);
    expect((await read(false,{focus:"codes"},tech)).statusCode).toBe(403);
    expect((await read(false,{focus:"codes"})).json().summary).toContain("0 issued");
    expect((await read(false,{site:"bb"})).statusCode).toBe(400);
    expect((await read(true,{prompt:"text"})).statusCode).toBe(400);
  } finally {
    listener.close(); await app.close(); await db.$disconnect(); rmSync(dir,{recursive:true,force:true});
  }
},30000);
