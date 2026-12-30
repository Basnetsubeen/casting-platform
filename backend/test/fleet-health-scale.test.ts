import { JourneyMeter } from "../src/alerts/quality.js";
import { PrismaClient } from "@prisma/client";
import { expect,it } from "vitest";
import { registerFleet } from "../src/fleet/routes.js";
import { serviceIds } from "../src/alerts/signals.js";
import { bearer,buildTestApp } from "./helpers.js";
it.skipIf(!process.env.FLEET_BRAND_TEST_URL)("aggregates scoped scores and all service checks across 2000 properties without paging through inventory",async()=>{
 const u = process.env.FLEET_BRAND_TEST_URL!;
 expect(new URL(u).hostname).toBe("127.0.0.1");
 expect(new URL(u).pathname).toBe("/fleet_brand_test");
 const db=new PrismaClient({datasourceUrl:u});
 const {app,tokenFor}=await buildTestApp(a=>registerFleet(a,db));
 const headers=bearer((await tokenFor("VIEWER")).token);
 const start=Date.now();
 const brand="health-scale-"+start;
 const meter=new JourneyMeter();
 for(let i=0;i<10;i++) meter.record("pair",i?201:503);
 const journeys={at:start,retryEnabled:true,paths:[{id:"wifi",confirmed:9,failed:1,pending:0,unconfirmed:0,slow:1,retried:2,restored:2,recovered:2,p95:5100}]};
 const report={journeys,quality:meter.snapshot(),services:serviceIds.map(id=>({id,state:id==="feeds"?"warning":"up"})),
 timeline:Array.from({length:60},(_,i)=>({at:start-i*60000,score:92}))};
 const rows=Array.from({length:2000},(_,i)=>({id:brand+i,name:"Test "+i,rooms:200,region:"Test",brand,keyHash:"fixture",received:new Date(),flagged:["feeds"],forecastKeys:["feeds"],healthScore:92,serviceChecks:report.services.map(s=>s.id+":"+s.state),healthReport:report}));
 try {
  for(let i=0;i<2000;i+=100)await db.fleetHotel.createMany({data:rows.slice(i,i+100)});
  const admin=bearer((await tokenFor("ADMINISTRATOR")).token);
  const evidence=[{image:"sha256:"+"a".repeat(64),names:["profile · pms"],state:"review",
    counts:{CRITICAL:1,HIGH:2,LOW:0,MEDIUM:0,UNKNOWN:0},findings:["CVE-test"],unsupported:false,
    scanned:Math.floor(start/1000),database:Math.floor(start/1000)-600}];
  for(let i=0;i<rows.length;i+=200)await db.fleetImageSnapshot.createMany({
    data:rows.slice(i,i+200).map(h=>({hotelId:h.id,access:0,reported:h.received,validUntil:new Date(start+180000),
      evidence,total:1,blocked:1,clear:0,critical:1,high:2,unknown:0})),
  });
  const imageStart=performance.now();
  const images=await app.inject({url:"/api/fleet/admin-centre/images?q="+brand,headers:admin});
  expect(images.json().totals).toMatchObject({hotels:2000,attention:2000,images:2000,critical:2000,high:4000});
  expect(images.json().rows).toHaveLength(15);
  expect(images.body.length).toBeLessThan(30000);
  console.log("Image summary across 2000 hotels in ms",Math.round(performance.now()-imageStart));
  const startAdmin=performance.now();
  const overview=await app.inject({url:"/api/fleet/admin-centre?q="+brand,headers:admin});
  expect(overview.json()).toMatchObject({total:2000,size:25});
  expect(overview.json().rows).toHaveLength(25);
  expect(overview.body.length).toBeLessThan(35000);
  console.log("Admin centre across 2000 hotels in ms",Math.round(performance.now()-startAdmin));
  const began=performance.now();
  const comparison=await app.inject({url:"/api/fleet/journeys?service=wifi&q="+brand,headers});
  expect(comparison.json()).toMatchObject({total:2000,reporting:2000,failed:2000,confirmed:18000,recovered:4000});
  expect(comparison.json().rows).toHaveLength(25);
  expect(comparison.body.length).toBeLessThan(20000);
  console.log("Journeys across 2000 hotels in ms",Math.round(performance.now()-began));
  await db.$executeRaw`INSERT INTO "JourneyHour" ("hotelId",simulated,service,hour,run,confirmed,failed,slow,recovered,unconfirmed)
    SELECT id,false,'wifi',date_trunc('hour',now() AT TIME ZONE 'UTC')-k*interval '1 hour',gen_random_uuid(),100,5,0,0,0
    FROM "FleetHotel" CROSS JOIN generate_series(0,47) k WHERE brand=${brand}`;
  const historyStart=performance.now();
  const trends=await app.inject({url:"/api/fleet/guest-history?service=wifi&q="+brand,headers});
  expect(trends.json()).toMatchObject({total:2000});
  expect(trends.json().rows).toHaveLength(20);
  const sample=trends.json().rows[0];
  expect(sample.current.confirmed+sample.prior.confirmed).toBeGreaterThanOrEqual(4700);
  expect(sample.points).toHaveLength(24);
  expect(trends.body.length).toBeLessThan(80000);
  console.log("Guest history for 2000 hotels in ms",Math.round(performance.now()-historyStart));
  const qualityStart=performance.now();
  const quality=await app.inject({url:"/api/fleet/quality?service=pair&q="+brand,headers});
  expect(quality.json()).toMatchObject({total:2000,risk:2000,rates:{pair:{ok:18000,failed:2000}}});
  expect(quality.json().rows).toHaveLength(25);
  expect(quality.body.length).toBeLessThan(20000);
  console.log("Quality across 2000 hotels in ms",Math.round(performance.now()-qualityStart));
  const times=[];
  for(let i=0;i<10;i++){
   const at=performance.now();
   const reply=await app.inject({url:"/api/fleet/hotels?brand="+brand+"&filter=forecast",headers});
   times.push(Math.round(performance.now()-at));
   const list=reply.json();
   expect(list.summary).toMatchObject({averageScore:92,scored:2000,forecast:2000,impacts:[{service:"feeds",count:2000}]});
   expect(list.summary.coverage.map((row: {service:string}) => row.service).sort()).toEqual([...serviceIds].sort());
   expect(list.rows).toHaveLength(25);
   expect(reply.body.length).toBeLessThan(20000);
  }
  console.log("Local summary response times in ms",times.join(", "));
 } finally {await db.fleetHotel.deleteMany({where:{brand}});await db.$disconnect();await app.close()}
},60000);
