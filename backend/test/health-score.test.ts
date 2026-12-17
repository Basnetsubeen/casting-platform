import { it, expect } from "vitest";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { inventory, report } from "../src/fleet/report.js";
import { assess } from "../src/fleet/health.js";
import { registerFleet } from "../src/fleet/routes.js";
import { Telemetry } from "../src/alerts/telemetry.js";
import { buildTestApp, bearer } from "./helpers.js";
import type { Signals } from "../src/alerts/signals.js";

const first = Date.now();
const base = {version:1 as const, captured:new Date(first).toISOString(), devices:[], rooms:[], controls:[]};
type State = Signals["services"][number]["state"];
const signals = (at:number,state:State):Signals => ({checkedAt:at, services:[
  { id:"casting-proxy", state }, { id:"device-manager", state:"up" },
]});
const counts = inventory(base);
function chain(states:State[], start=first, spacing=60000, faults:number[]=[]) {
  let current = assess(undefined,counts,[],start);
  states.forEach((state,i)=>{
    const at = start + spacing*i;
    current = assess(signals(at,state),{...counts,devices:10,faults:faults[i]??0},current.healthWindow,at);
  });
  return current;
}
it("detects degradation, intermittent services and rising device faults from independent observations",()=>{
  const bad = chain(["warning","warning","warning"]);
  expect(bad.healthScore).toBe(92);
  expect(bad.forecastKeys).toEqual(["casting-proxy"]);
  expect(chain(["up","down","up","down"]).forecastKeys).toEqual(["casting-proxy"]);
  expect(chain(["up","down","down","down"]).forecastKeys).toEqual([]);
  expect(chain(["up","down","up","down","up"]).forecastKeys).toEqual(["casting-proxy"]);
  expect(chain(["up","up","up"],first,60000,[0,1,2]).forecastKeys).toEqual(["device-manager"]);
  expect(chain(["up","up","up"],first,60000,[0,2,1]).forecastKeys).toEqual([]);
  expect(chain(["down","down","down"]).healthScore).toBe(75);
  expect(chain(["warning","warning","up"]).forecastKeys).toEqual([]);
  expect(chain(["warning","warning","warning"],first,0).forecastKeys).toEqual([]);
  expect(chain(["warning","warning","warning"],first,181000).forecastKeys).toEqual([]);
  expect(chain(["up","down","unknown","down","up"]).forecastKeys).toEqual([]);
  expect(chain(Array(90).fill("up")).healthWindow).toHaveLength(60);
});
it("projects the threshold only for a sustained decline across comparable services",()=>{
  const point = (i:number,stored:unknown) => {
    const sample = signals(first+60000*i,i===0?"up":"warning");
    sample.services[1].state = i===2?"warning":"up";
    return assess(sample,counts,stored,sample.checkedAt);
  };
  const a=point(0,[]), b=point(1,a.healthWindow), c=point(2,b.healthWindow);
  expect(c.healthReport).toMatchObject({predictions:[{reason:"Score may fall below 80",id:"device-manager"}]});
  expect(chain(["up","warning","warning"]).forecastKeys).toEqual([]);
});
it("keeps incomplete, delayed and future evidence out of live scores and exports only service states",()=>{
  const missing = {checkedAt:first,services:[{id:"feeds" as const,state:"unknown" as const}]};
  for(const sample of [undefined,missing,signals(first-91000,"down"),signals(first+11000,"up")])
    expect(assess(sample,counts,[],first).healthScore).toBeNull();
  expect(report.safeParse({...base,signals:{...missing,services:[...missing.services,...missing.services]}}).success).toBe(false);
  expect(report.safeParse({...base,signals:{...missing,services:[{id:"custom",state:"up"}]}}).success).toBe(false);
  const source = new Telemetry();
  source.record(first,{recovery:"active",conditions:[],skipped:[],events:[],
    services:[{id:"feeds",name:"private",state:"down",detail:"private"}]});
  expect(source.signals(first)).toEqual({checkedAt:first,services:[{id:"feeds",state:"down"}]});
  expect(source.signals(first+91000)).toBeUndefined();
});
const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("negotiates signals, persists history and filters forecasts, excludes stale scores and clears on rotation",async()=>{
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_scope_test");
  const db = new PrismaClient({datasourceUrl:url});
  const {app,tokenFor} = await buildTestApp(a=>registerFleet(a,db));
  const id=randomUUID(), path="/api/fleet/hotels";
  try {
    const headers=bearer((await tokenFor("ADMINISTRATOR")).token);
    const registered=await app.inject({method:"POST",url:path,headers,payload:{id,name:id,brand:id,region:"test"}});
    const key=bearer(registered.json().key);
    const post=(at:number,sample?:Signals)=>app.inject({method:"POST",url:"/api/fleet/report/"+id,headers:key,
      payload:{...base,captured:new Date(at).toISOString(),signals:sample}});
    const get=async(suffix:string)=>(await app.inject({url:path+suffix,headers})).json();
    const start=Date.now()-80000;
    expect((await post(start-1000)).headers["x-fleet-health"]).toBe("1");
    expect((await get("?brand="+id)).summary.averageScore).toBeNull();
    // Independent clock readings over 90s, with no sleep or external dependency.
    for(let i=0;i<3;i++){
      const at=start+40000*i;
      expect((await post(at,signals(at-8000+i*5000,"warning"))).statusCode).toBe(204);
    }
    expect((await post(start)).statusCode).toBe(409);
    const list=await get("?filter=forecast&brand="+id+"&service=casting-proxy");
    expect(list.summary).toMatchObject({averageScore:92,scored:1,forecast:1,impacts:[{service:"casting-proxy",count:1}]});
    expect(list.total).toBe(1);
    expect(list.summary.coverage).toMatchObject([{service:"casting-proxy",degraded:1,count:1},{service:"device-manager",up:1,count:0}]);
    expect(list.rows[0]).not.toHaveProperty("healthWindow");
    expect((await get("/"+id)).healthReport.timeline).toHaveLength(3);
    await db.fleetHotel.update({where:{id},data:{received:new Date(Date.now()-200000)}});
    expect((await get("?brand="+id)).summary).toMatchObject({scored:0,averageScore:null,forecast:0,impacts:[]});
    expect((await get("/"+id)).healthReport).toBeNull();
    expect((await app.inject({method:"POST",url:path+"/"+id+"/rotate",headers})).statusCode).toBe(200);
    expect((await db.fleetHotel.findUniqueOrThrow({where:{id}})).healthWindow).toEqual([]);
  } finally {
    await db.fleetHotel.deleteMany({where:{id}});
    await app.close(); await db.$disconnect();
  }
});
