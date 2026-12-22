import { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { buildTestApp, bearer } from "./helpers.js";
import { manualGuide, readSync, registerGuideSync } from "../src/iptv/guide-sync.js";
import { registerIptvGuide } from "../src/iptv/guide.js";
import { publicFeed, publicAddress } from "../src/iptv/guide-source.js";
import { diagnoseChannels, diagnosePages, observePages, assessPlayer } from "../src/alerts/guest-diagnostics.js";
import { JourneyMeter } from "../src/alerts/quality.js";
import { AlertEngine } from "../src/alerts/engine.js";
import type { Snapshot } from "../src/alerts/checks.js";
import { noHealth } from "../src/iptv/routes.js";
import { IptvPlaybackDiagnostics, playerWindow } from "../src/iptv/playback.js";

const base = Date.parse("2026-12-20T03:00:00Z");
const xml = (title:string, omit = false) => Buffer.from("<tv>" + (omit ? ["a"] : ["a","b"]).map(id =>
  '<programme channel="'+id+'" start="20261220020000 +0000" stop="20261220070000 +0000"><title>'+title+'</title></programme>').join("")+"</tv>");
const sample = (): Snapshot => ({conditions:[],skipped:[],services:[],events:[],recovery:"observe"});

it("limits untrusted feeds to direct public HTTPS", () => {
  for (const url of ["http://feed.test","https://127.1","https://[::1]","https://a:b@feed.test","https://feed.test?token=a","https://feed.test:8443"])
    expect(publicFeed(url)).toBe(false);
  expect(publicFeed("https://feed.test/tv.xml.gz")).toBe(true);
  for (const ip of ["127.0.0.1","10.0.0.2","192.168.1.1","169.254.169.254","::1","224.0.0.1","100.64.1.1"])
    expect(publicAddress(ip)).toBe(false);
});

it("spots deteriorating success rates and frequent backup switches",()=>{
  const w = playerWindow();
  w.previous.started=20; w.current.started=18; w.current.unavailable=2;
  expect(assessPlayer(w)).toMatchObject({success:90,previous:100,issue:"Rising failures"});
  w.current.fallback=6;
  expect(assessPlayer(w).issue).toBe("Frequent failover");
  expect(assessPlayer(playerWindow()).success).toBeNull();
});

it("measures all three pages separately and debounces fresh observations",async()=>{
  let t=base;
  const pages=new JourneyMeter(()=>t), actions=new JourneyMeter(()=>t);
  const sessions=new JourneyMeter(()=>t);
  const {app}=await buildTestApp(a=>{
    observePages(a,pages,sessions);
    a.get("/api/sessions/:guestSessionId/authorize-proxy", async(_,reply)=>reply.code(401).send({}));
    for(const path of ["/api/rooms/:roomNumber/pairing-code","/api/portal/config","/api/tv/home"])
      a.get(path,async (_,reply)=>reply.code(503).send({}));
  });
  await app.inject("/api/sessions/guest-private/authorize-proxy");
  expect(sessions.snapshot().current.pair.refused).toBe(1);
  expect(pages.snapshot().current.pair.refused).toBe(0);
  const alerts=new AlertEngine();
  const poll=()=>{
    const s=sample();
    const rows=diagnosePages(s,pages,actions,sessions);
    expect(JSON.stringify(rows)).not.toContain("guest-private");
    return alerts.step(s,[],new Date(t));
  };
  const fail=async()=>{
    t+=1000;
    for(const path of ["/api/rooms/guest-private/pairing-code","/api/portal/config","/api/tv/home"])
      await app.inject({url:path+"?name=guest-private"});
  };
  await fail();await fail();await fail();
  expect(poll()).toHaveLength(0);
  expect(poll()).toHaveLength(0);
  await fail();
  const incidents = poll();
  expect(incidents).toHaveLength(3);
  expect(JSON.stringify(incidents)).toContain("Casting · Page");
  expect(JSON.stringify(incidents)).toContain("Guest Wi-Fi · Page");
  t+=16*60000;
  const s=sample();
  expect(diagnosePages(s,pages,actions,sessions).every(r=>r.stages[0].previous===4)).toBe(true);
  expect(s.skipped).toContain("experience:wifi:0");
  await app.close();
});

const url=process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("runs timed XMLTV imports, retries failed feeds and protects manual updates in PostgreSQL",async()=>{
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_scope_test");
  const db=new PrismaClient({datasourceUrl:url});
  let now=base;
  const clock=()=>now;
  const feed=vi.fn(async (_url:string)=>xml("First"));
  let runner!: ReturnType<typeof registerGuideSync>;
  const {app,tokenFor}=await buildTestApp(a=>{
    runner=registerGuideSync(a,db,feed,clock);
    registerIptvGuide(a,db,clock,manualGuide);
  });
  const headers=bearer((await tokenFor("ADMINISTRATOR")).token);
  const path="/api/admin/iptv/guide-sync";
  const payload={source:"https://guide.test/guide.xml",enabled:true,minutes:15};
  expect(await db.iptvChannel.count()).toBe(0);
  expect(await db.iptvGuideProgramme.count()).toBe(0);
  expect(await db.siteConfig.findUnique({where:{id:"iptv-guide-sync"}})).toBeNull();
  try {
    for(const [number,id] of ["a","b"].entries()) await db.iptvChannel.create({data:{
      id,guideId:id,name:id,number:number+1,source:"private-url",kind:number?"RADIO":"TV",isActive:true}});
    expect((await app.inject({url:path})).statusCode).toBe(401);
    expect((await app.inject({method:"PUT",url:path,payload,headers:bearer((await tokenFor("VIEWER")).token)})).statusCode).toBe(403);
    for(const role of ["IT_TECHNICIAN","CONTENT_EDITOR"] as const)
      expect((await app.inject({method:"PUT",url:path,payload,headers:bearer((await tokenFor(role)).token)})).statusCode).toBe(403);
    expect((await app.inject({method:"PUT",url:path,payload,headers})).statusCode).toBe(200);
    await Promise.all([runner.run(),runner.run()]);
    expect(feed).toHaveBeenCalledTimes(1);
    expect((await readSync(db)).programmes).toBe(2);
    await runner.run();
    expect(feed).toHaveBeenCalledTimes(1);
    const tv=async()=> (await app.inject({url:"/api/iptv/guide"})).json();
    expect((await tv()).b[0].title).toBe("First");
    const reports=new IptvPlaybackDiagnostics(clock);
    for(let i=0;i<3;i++)reports.record({event:"unavailable",channelId:"a",source:"primary",reason:"no_signal"});
    const snapshot=sample();
    const rows=await diagnoseChannels(snapshot,db,{...noHealth,view:()=>({primary:{status:"healthy",checkedAt:new Date(now).toISOString()},backup:null,preferred:"primary"}),probeStale:()=>false},reports,now);
    expect(rows[0].advice).toContain("codecs");
    expect(JSON.stringify(rows)).not.toContain("private-url");
    expect(snapshot.conditions[0].severity).toBe("critical");
    const alerts=new AlertEngine();
    const checkStream=async(at:number)=>{
      const state=sample();
      const result=await diagnoseChannels(state,db,{...noHealth,view:c=>({
        primary:{status:"healthy",checkedAt:new Date(at).toISOString(),quality:{
          method:"RTP",packets:500,missing:0,jitterMs:2,lossPct:0,picture:"black",sound:"present",
          faults:c.id==="a"?["Black screen"]:[],confirmed:[]}},
        backup:null,preferred:"primary"}),probeStale:()=>false},new IptvPlaybackDiagnostics(clock),at);
      expect(JSON.stringify([state,result])).not.toContain("private-url");
      expect(result[0].quality.primary?.picture).toBe("black");
      return alerts.step(state,[],new Date(at));
    };
    expect(await checkStream(now)).toHaveLength(0);
    expect(await checkStream(now)).toHaveLength(0);
    expect(await checkStream(now+30000)).toMatchObject([{type:"open",condition:{key:"stream:a:primary"}}]);
    now+=15*60000;
    feed.mockResolvedValueOnce(xml("Partial",true));
    expect((await runner.run())?.failures).toBe(1);
    expect((await tv()).a[0].title).toBe("First");
    now+=5*60000;
    feed.mockResolvedValueOnce(Buffer.from("<tv><programme>"));
    expect((await runner.run())?.failures).toBe(2);
    const issue=sample();
    await diagnoseChannels(issue,db,noHealth,reports,now);
    expect(issue.conditions.some(c=>c.key==="guide:sync")).toBe(true);
    now+=10*60000;
    feed.mockResolvedValueOnce(xml("Recovered"));
    expect((await runner.run())?.failures).toBe(0);
    expect((await tv()).a[0].title).toBe("Recovered");
    expect(await db.auditEvent.count({where:{username:"IPTV scheduler",status:502}})).toBe(2);
    let release!:(data:Buffer)=>void;
    feed.mockImplementationOnce(()=>new Promise(r=>{release=r}));
    const running=runner.run(true);
    await vi.waitFor(()=>expect(release).toBeDefined());
    expect((await app.inject({method:"POST",url:path+"/run",headers})).statusCode).toBe(409);
    expect((await app.inject({url:"/api/admin/iptv/guide",method:"PUT",headers:{...headers,"content-type":"text/xml"},payload:xml("Manual")})).statusCode).toBe(200);
    release(xml("Late"));
    await running;
    expect((await tv()).a[0].title).toBe("Manual");
    await app.inject({method:"PUT",url:path,payload:{...payload,enabled:false},headers});
    now+=60*60000;
    expect(await runner.run()).toBeUndefined();
    expect((await app.inject({method:"POST",url:path+"/run",headers})).json().programmes).toBe(2);
  } finally {
    await db.auditEvent.deleteMany({where:{username:"IPTV scheduler"}});
    await db.iptvGuideProgramme.deleteMany({where:{guideId:{in:["a","b"]}}});
    await db.iptvChannel.deleteMany({where:{id:{in:["a","b"]}}});
    await db.siteConfig.deleteMany({where:{id:"iptv-guide-sync"}});
    await app.close();
    await db.$disconnect();
  }
},20000);
