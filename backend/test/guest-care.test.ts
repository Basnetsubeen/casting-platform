import { expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { Experience } from "../src/alerts/experience.js";
import { registerGuestCare, diagnose, triage } from "../src/alerts/guest-care.js";
import { bearer, buildTestApp } from "./helpers.js";

const room = { roomNumber:"201", stayId:"private-stay", chromecastIp:"192.0.2.1" };
const hardware={tvs:[],tablet:null,controls:[],duplicate:false};
const monitor={at:1000, stale:false, services:[{id:"casting-proxy", name:"Cast discovery",state:"down" as const,detail:"private-detail"}]};

it("requires a staff permission, hides secrets and forgets a stay even when a receipt arrives late",async()=>{
  const rooms=[{...room}];
  const db={room:{findMany:vi.fn(async()=>rooms),findFirst:vi.fn(async()=>({tvs:[],tablet:{tokenHash:"private-token",lastSeen:null}}))}} as unknown as PrismaClient;
  const x=new Experience();
  x.begin("cast","private-receipt",undefined,"201",undefined,room.stayId);
  const {app,tokenFor}=await buildTestApp(a=>registerGuestCare(a,db,x,()=>monitor,()=>[]));
  try {
    const url="/api/ops/guest-care?room=201";
    expect((await app.inject({url})).statusCode).toBe(401);
    expect(db.room.findMany).not.toHaveBeenCalled();
    const headers=bearer((await tokenFor("VIEWER")).token);
    const request=()=>app.inject({url,headers});
    const first=await request();
    expect(first.statusCode).toBe(200);
    expect(first.headers["cache-control"]).toContain("no-store");
    expect(first.body).not.toMatch(/private|192\.0/);
    expect(first.json().report.events[0].result).toBe("pending");
    rooms[0].stayId="next";
    x.finish("cast","private-receipt",false);
    expect((await request()).json()).toMatchObject({queue:[],report:{events:[]}});
    expect((await app.inject({url:url+"&stay=foo",headers})).statusCode).toBe(400);
    rooms.length=0;
    expect((await request()).statusCode).toBe(404);
  } finally {await app.close();}
});

it("links concurrent failures only to fresh matching dependencies and prioritises isolation",()=>{
  const x=new Experience(()=>1000);
  const rooms=[room,{...room,roomNumber:"202"}];
  for (const r of rooms) {
    x.begin("cast",r.roomNumber,undefined,r.roomNumber,undefined,r.stayId);
    x.finish("cast",r.roomNumber,false);
  }
  const ev=x.evidence(rooms);
  const {affected,queue}=triage(ev,1000);
  expect(queue).toHaveLength(2);
  const events=ev.get("201")!;
  const paths=diagnose(events,hardware,monitor,1000,affected);
  expect(paths.map(p=>p.status)).toEqual(["No evidence","Likely cause","No evidence","No evidence"]);
  expect(paths[1].next).toContain("2 rooms");
  expect(diagnose(events,hardware,{...monitor,stale:true},1000,affected)[1].status).toBe("Failed");
  expect(diagnose(events,{...hardware,duplicate:true},monitor,1000,affected)[1].status).toBe("Blocked");
  const turnover=diagnose(events,{...hardware,tvs:[{resetId:"x",lastSeen:null}]},monitor,1000,affected);
  expect(turnover.slice(1,3).every(p=>p.status==="Blocked")).toBe(true);
});

it("does not count a retry alone, a missing launch or another stay as confirmed recovery",async()=>{
  let now=1;
  const x=new Experience(()=>now,()=>true,undefined,true);
  for(const id of ["wifi","cast","room","iptv","launch"] as const) x.begin(id,id,undefined,"201",undefined,room.stayId);
  await x.retry("iptv",async()=>true);
  expect(x.evidence([room]).get("201")!.every(e=>e.result==="pending")).toBe(true);
  for(const id of ["wifi","cast","room","iptv"] as const) {
    x.markRetried(id,id);
    x.finish(id,id);
  }
  now+=310000;
  const ev=x.evidence([room]);
  expect(triage(ev,now).queue).toEqual([]);
  expect(diagnose(ev.get("201")!,hardware,{...monitor,stale:true},now,triage(ev,now).affected).every(p=>p.status==="Recovered")).toBe(true);
  now+=900000;
  expect(x.evidence([room]).size).toBe(0);
});

it("bounds follow-up reconciliation, observes maintenance and retires revoked Wi-Fi sessions",async()=>{
  let now=0, allowed=true;
  const x=new Experience(()=>now,()=>allowed);
  const sync=vi.fn(async()=>false);
  x.begin("wifi","a");
  for (now of [15000,25000,45000,80000]) await x.recoverSilent(sync);
  expect(sync).toHaveBeenCalledTimes(2);
  x.begin("wifi","b");
  now+=16000;
  allowed=false;
  await x.recoverSilent(sync);
  x.wifiSnapshot()!([]);
  allowed=true;
  await x.recoverSilent(sync);
  expect(sync).toHaveBeenCalledTimes(2);
});
