import {PrismaClient} from "@prisma/client";
import {expect,it} from "vitest";
import {registerCapacityPlan} from "../src/capacity-plan.js";
import {bearer,buildTestApp} from "./helpers.js";
import {decide,flowProblem,type Plan} from "../../cms/app/lib/gateway.js";
import {compareDrops,feedRisk,channelWarnings} from "../../cms/app/lib/media-review.js";

const plan = {
  ports:[{portId:"port1",role:"WAN"},{portId:"port2",role:"CORPORATE",subnet:"10.0.0.0/24",internet:true}],
  addressLists:[{name:"office", entries:["10.0.0.128/25"]},{name:"servers",entries:["203.0.113.9"]}],
  rules:[{from:"port2", to:"port1",protocol:"tcp",port:443,action:"drop",sourceList:"office",destinationList:"servers"}]
} as Plan;
const https = {protocol:"tcp",port:443} as const;
it("resolves both lists in policy order and leaves incomplete matches conditional",()=>{
  const test=(source:string,destination="203.0.113.9")=>decide(plan,"port2","",https,new Date(),{source,destination});
  expect(test("10.0.0.128")).toMatchObject({rule:0,allow:false,maybe:[]});
  expect(test("10.0.0.127")).toMatchObject({rule:null,allow:true,maybe:[]});
  expect(test("","203.0.113.10").maybe).toEqual([]);
  expect(test("").maybe).toEqual([0]);
  expect(test("10.0.0.221","").maybe).toEqual([0]);
});
it("rejects ambiguous services and addresses that cannot traverse the selected path",()=>{
  for(const address of ["10.0.0.01","10.0.0.256","10.0.1.2","abc"])
    expect(flowProblem(plan,"port2","",address,"",https)).toBeTruthy();
  expect(flowProblem(plan,"port2","","","10.0.0.2",https)).toBeTruthy();
  expect(flowProblem(plan,"port2","","","",{...https,portEnd:445})).toBeTruthy();
  expect(flowProblem(plan,"port2","","10.0.0.1","203.0.113.1",https)).toBe("");
});
it("normalizes cast drops by exposure and excludes today and insufficient history",()=>{
  const days = Array.from({length:14},(_,i)=>({day:"2026-04-"+String(i+1).padStart(2,"0"),hours:1,cuts:i===13?100:0}));
  expect(compareDrops(days)?.rising).toBe(false);
  days[7].cuts=3;
  expect(compareDrops(days)).toMatchObject({rising:true,change:0.5});
  days[7].hours=15;
  expect(compareDrops(days)?.rising).toBe(false);
  days[1].hours=0;days[2].hours=0;days[3].hours=0;days[4].hours=0;
  expect(compareDrops(days)).toBeNull();
  expect(compareDrops(days.slice(2))).toBeNull();
});
it("checks TV and radio backup diversity without opening the streams",()=>{
  const source="udp://@239.1.1.2:5000";
  expect(feedRisk({source,backupSource:"rtp://239.1.1.2:5000"})).toBe("Same endpoint");
  expect(feedRisk({source,backupSource:"udp://239.1.1.3:5000"})).toBeNull();
  expect(feedRisk({source,backupSource:null})).toBe("No backup");
  expect(feedRisk({source:"https://ONE.example/x",backupSource:"https://one.example/y"})).toBe("Same host or group");
  expect(feedRisk({source,backupSource:"bad"})).toBe("Check address");
  const rows = Array.from({length:5000},(_,i)=>({id:String(i),number:i+1,name:"News",source,backupSource:null}));
  expect(channelWarnings(rows).get("1")).toEqual(["Same name as channel 1, 3, 4 and 4996 more","Same address as channel 1, 3, 4 and 4996 more"]);
});

const dbUrl = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!dbUrl)("persists one administrator's estimate, rejects concurrent overwrites and restricts reads and writes",async()=>{
  expect(new URL(dbUrl!).hostname).toBe("127.0.0.1");
  expect(new URL(dbUrl!).pathname).toMatch(/_test$/);
  const db = new PrismaClient({datasourceUrl:dbUrl});
  const {app,tokenFor}=await buildTestApp(a=>registerCapacityPlan(a,db));
  const url="/api/network/capacity-plan", id="firewall-capacity-plan";
  const headers=bearer((await tokenFor("IT_TECHNICIAN")).token),desk=bearer((await tokenFor("FRONT_DESK")).token);
  const payload={revision:null,counts:[1500,700,700,4000,101,8],reserve:25};
  const save=(revision:string|null)=>app.inject({method:"PUT",url,headers,payload:{...payload,revision}});
  try {
    expect((await app.inject({url,headers:desk})).statusCode).toBe(403);
    expect((await app.inject({method:"PUT",url,headers:desk,payload})).statusCode).toBe(403);
    expect((await app.inject({method:"PUT",url,headers,payload:{...payload,reserve:100}})).statusCode).toBe(400);
    const first=await save(null);
    expect(first.statusCode).toBe(200);
    expect((await save(null)).statusCode).toBe(409);
    const edits=await Promise.all([save(first.json().plan.revision),save(first.json().plan.revision)]);
    expect(edits.map(r=>r.statusCode).sort()).toEqual([200,409]);
    await db.$disconnect();
    expect((await app.inject({url,headers})).json()).toEqual(edits.find(r=>r.statusCode===200)!.json());
  } finally {
    await db.siteConfig.deleteMany({where:{id}});
    await app.close();await db.$disconnect();
  }
});
