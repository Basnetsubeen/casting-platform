import { it, expect, afterEach, vi } from "vitest";
import { security, securityFindings } from "../src/alerts/security.js";
import { AlertEngine } from "../src/alerts/engine.js";
import { assessSecurity, recommend } from "../src/fleet/security.js";
import { buildTestApp, bearer } from "./helpers.js";
import { registerFleet } from "../src/fleet/routes.js";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";

const at = Date.now();
const sample = {at, login:8, denied:5, ssh:30, firewall:"changed" as const};
const site = {id:"secret-id",name:"secret-name",region:"secret-region",received:new Date(at),
  healthSimulated:false,healthReport:{at,security:sample,services:[{id:"iptv-hls",state:"down"}]}};
afterEach(()=>{vi.unstubAllEnvs();vi.useRealTimers();});

it("debounces elevated counts, keeps unknown sources out of the all-clear path",()=>{
  const s=securityFindings(sample);
  expect(s.conditions.map(c=>c.severity)).toEqual(["warning","warning","critical","critical"]);
  const engine=new AlertEngine();
  expect(engine.step(s,[],new Date(at))).toHaveLength(0);
  expect(engine.step(s,[],new Date(at+30000))).toHaveLength(4);
  const unknown=securityFindings({...sample,ssh:null,firewall:"unknown"});
  expect(unknown.skipped).toEqual(["security:ssh","security:firewall"]);
  expect(security.safeParse({...sample, raw:"untrusted text"}).success).toBe(false);
  expect(assessSecurity(site,at+180001)).toMatchObject({partial:true,sample:null,findings:[],faults:[]});
});

it("allows only relevant playbooks, keeps policy precedence and uses a bounded local request",async()=>{
  vi.useFakeTimers();
  vi.stubEnv("FLEET_LOCAL_TRIAGE","1").stubEnv("FLEET_MODEL_HOST","loopback");
  const data=assessSecurity(site,at);
  const send=vi.fn(async (_url:unknown,_opts?:RequestInit)=>new Response(JSON.stringify({done:true,response:'{"first":"firewall"}'})));
  expect((await recommend(data,send)).source).toBe("local");
  const [url,req]=send.mock.calls[0];
  expect(url).toBe("http://127.0.0.1:11434/api/generate");
  expect(req?.redirect).toBe("error");
  expect(String(req?.body)).not.toMatch(/secret-|Authorization|script|token"/);
  expect((await recommend(data,send)).source).toBe("busy");
  for (const [value,source] of [["media","policy"],["unrelated","unavailable"],["cast","unavailable"]]) {
    vi.advanceTimersByTime(6000);
    const result=await recommend(data,async()=>new Response(JSON.stringify({done:true,response:JSON.stringify({first:value})})));
    expect(result.source).toBe(source);
    expect(result.steps).toHaveLength(5);
  }
  vi.advanceTimersByTime(6000);
  const bad=await recommend(data,async()=>{throw Error("unreachable");});
  expect(bad.source).toBe("unavailable");
  vi.stubEnv("FLEET_LOCAL_TRIAGE","0");
  expect((await recommend(data,send)).source).toBe("rules");
  expect(send).toHaveBeenCalledTimes(1);
});

const url=process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("limits security reports and model review by role and brand and records the checklist",async()=>{
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_scope_test");
  vi.stubEnv("FLEET_LOCAL_TRIAGE","0");
  const db=new PrismaClient({datasourceUrl:url});
  const {app,store,tokenFor}=await buildTestApp(a=>registerFleet(a,db));
  const admin=await tokenFor("ADMINISTRATOR"),tech=await tokenFor("IT_TECHNICIAN"),viewer=await tokenFor("VIEWER");
  const base="/api/fleet/hotels/",id=randomUUID(),path=base+"portfolio/security?q="+id;
  const check=(jwt:string)=>app.inject({url:path,headers:bearer(jwt)});
  const review=(payload:object)=>app.inject({method:"POST",url:base+id+"/triage",headers:bearer(tech.token),payload});
  try {
    const create=await app.inject({method:"POST",url:"/api/fleet/hotels",headers:bearer(admin.token),
      payload:{id,name:"Security QA",region:"APAC",brand:"Sofitel"}});
    const report=await app.inject({method:"POST",url:"/api/fleet/report/"+id,headers:bearer(create.json().key),
      payload:{version:1,captured:new Date().toISOString(),security:{...sample,at:Date.now()},usage:{at:Date.now(),values:{rating:63}},rooms:[],controls:[],devices:[]}});
    expect(report.statusCode).toBe(204);
    expect(report.headers["x-fleet-security"]).toBe("1");
    expect((await check(viewer.token)).statusCode).toBe(403);
    const hotel=await app.inject({url:base+id,headers:bearer(viewer.token)});
    expect(hotel.json().healthReport).not.toHaveProperty("security");
    expect((await check(tech.token)).json().rows[0].rating).toBe(63);
    // Each report holds five minutes. The day adds them up, and a repeated reading counts once.
    expect((await check(tech.token)).json().rows[0].day).toBeNull();
    const at=Math.floor(Date.now()/3600000)*3600000, found=(minute:number,threats:number,blocked:number)=>app.inject({method:"POST",url:"/api/fleet/report/"+id,headers:bearer(create.json().key),
      payload:{version:1,captured:new Date().toISOString(),security:{...sample,at:Date.now()},usage:{at:at+minute,values:{rating:63,threats,blocked}},rooms:[],controls:[],devices:[]}});
    await db.fleetSample.deleteMany({where:{hotelId:id}});
    for (const [m,t,b] of [[1,5,4],[2,3,1],[2,3,1]]) await found(m,t,b);
    expect((await check(tech.token)).json().rows[0]).toMatchObject({rating:63,day:{threats:8,blocked:5}});
    await store.update(tech.user.id,{fleetBrands:["Mantra"]});
    expect((await check(tech.token)).json().total).toBe(0);
    expect((await review({})).statusCode).toBe(404);
    await store.update(tech.user.id,{fleetBrands:["Sofitel"]});
    expect((await check(tech.token)).json()).toMatchObject({review:1,missing:0});
    expect((await review({prompt:"untrusted"})).statusCode).toBe(400);
    expect((await review({})).json().steps).toHaveLength(4);
    expect(await db.auditEvent.count({where:{target:{startsWith:id},method:"REVIEW"}})).toBe(1);
  } finally {
    await db.auditEvent.deleteMany({where:{target:{startsWith:id}}});
    await db.fleetHotel.deleteMany({where:{id}});
    await app.close();
    await db.$disconnect();
  }
});
