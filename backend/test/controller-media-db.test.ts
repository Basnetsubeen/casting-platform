import {randomUUID} from "node:crypto";
import {PrismaClient} from "@prisma/client";
import {expect,it} from "vitest";
import {registerAnnouncements} from "../src/announcements.js";
import {registerAudit} from "../src/audit.js";
import {PrismaTvStore} from "../src/tv/store.js";
import {guardCastTests,sharedTestFailures} from "../src/cast-safety.js";
import {registerDeviceRoutes} from "../src/device-routes.js";
import {bearer,buildTestApp} from "./helpers.js";

const url=process.env.FLEET_SCOPE_TEST_URL;
function localDatabase(){
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toMatch(/_test$/);
  return new PrismaClient({datasourceUrl:url});
}
it.skipIf(!url)("keeps a series private until each window, pauses one occurrence and rejects stale edits",async()=>{
  const db=localDatabase(), title=randomUUID();
  const now=Date.now(), start=now+3600000, end=start+3600000, date=(t:number)=>new Date(t).toISOString();
  let clock=now;
  const {app,tokenFor,store}=await buildTestApp(a=>{
    registerAudit(a);
    registerAnnouncements(a,db,()=>new Date(clock));
  });
  try{
    const headers=bearer((await tokenFor("CONTENT_EDITOR")).token), desk=bearer((await tokenFor("FRONT_DESK")).token);
    const payload={title,message:"Breakfast",startDate:date(start),endDate:date(end),frequency:"weekly",count:3};
    const series="/api/admin/announcement-series", list="/api/admin/announcements", base="/api/announcements";
    const visible=async()=> (await app.inject({url:base})).json().filter((a:any)=>a.title===title);
    const home=async()=> (await new PrismaTvStore(db).content()).announcements.filter(a=>a.title===title);
    expect((await app.inject({url:list})).statusCode).toBe(401);
    expect((await app.inject({url:list,headers:desk})).statusCode).toBe(403);
    expect((await app.inject({url:series,method:"POST",headers:desk,payload})).statusCode).toBe(403);
    for(const bad of [{count:13},{frequency:"always"},{endDate:date(start)},{endDate:date(start+8*86400000)},{backgroundColor:"url(x)"}])
      expect((await app.inject({url:series,method:"POST",headers,payload:{...payload,...bad}})).statusCode).toBe(400);
    expect((await app.inject({url:series,method:"POST",headers,payload})).json()).toEqual({count:3});
    const rows=(await app.inject({url:list,headers})).json().announcements.filter((a:any)=>a.title===title);
    expect(rows).toHaveLength(3);
    expect(await visible()).toHaveLength(0);
    expect(await home()).toHaveLength(0);
    clock=start;
    const [row]=await visible();
    expect(row.startDate).toBe(date(start));
    const item=base+"/"+row.id;
    const put=(data:object)=>app.inject({url:item,headers,method:"PUT",payload:data});
    expect((await put({startDate:date(end)})).statusCode).toBe(400);
    const paused=(await put({version:row.updatedAt,isActive:false})).json();
    expect(paused.isActive).toBe(false);
    expect(await visible()).toHaveLength(0);
    expect((await put({version:row.updatedAt,message:"stale"})).statusCode).toBe(409);
    expect((await put({version:paused.updatedAt,isActive:true})).statusCode).toBe(200);
    clock=end;
    expect(await visible()).toHaveLength(0);
    clock=start+7*86400000;
    expect(await visible()).toHaveLength(1);
    expect((await app.inject({url:item+"?version="+encodeURIComponent(row.updatedAt),method:"DELETE",headers})).statusCode).toBe(409);
    clock=now;
    expect((await app.inject({url:base,method:"POST",headers,payload:{title,message:"Now"}})).statusCode).toBe(200);
    expect((await home()).map(a=>a.message)).toEqual(["Now"]);
    const current=(await visible())[0];
    expect((await app.inject({url:base+"/"+current.id+"?version="+encodeURIComponent(current.updatedAt),method:"DELETE",headers})).statusCode).toBe(200);
    expect(await home()).toHaveLength(0);
    expect((await store.listAudit(50)).some(e=>e.target.includes("weekly x3") && e.status===200)).toBe(true);
  }finally{await app.close();await db.announcement.deleteMany({where:{title}});await db.$disconnect()}
});

it.skipIf(!url)("requires fresh vacant-room evidence for a manual clip and waits for all screen resets",async()=>{
  const db=localDatabase(),room=randomUUID().slice(0,8);
  const receiver={id:"test",room,casting:false,live:true,checkoutPending:false};
  let at=Date.now(),runs=0;
  const call=guardCastTests(db,async method=>{
    if(method==="GET")return {status:200,body:{at,devices:[receiver]}};
    runs++;return {status:200,body:{ok:true}};
  });
  const {app,tokenFor}=await buildTestApp(a=>registerDeviceRoutes(a,call));
  try{
    const headers=bearer((await tokenFor("IT_TECHNICIAN")).token);
    const test=async()=> (await app.inject({url:"/api/dm/casting/test/test",method:"POST",headers,payload:{}})).statusCode;
    expect(await test()).toBe(409);
    const r=await db.room.create({data:{roomNumber:room,chromecastIp:"",pairingCode:"4343",pairingCodeUntil:new Date(),reservationId:"reserved",guestDeparture:new Date(0)}});
    expect(await test()).toBe(409);
    const where={id:r.id};
    await db.room.update({where,data:{reservationId:null,tvs:{create:[{label:"A",resetId:"pending",tokenHash:randomUUID()},{label:"B",tokenHash:randomUUID()}]}}});
    expect(await test()).toBe(409);
    await db.roomTv.updateMany({where:{roomId:r.id},data:{resetId:null}});
    at-=120000;
    expect(await test()).toBe(409);
    at=Date.now();receiver.checkoutPending=true;
    expect(await test()).toBe(409);
    receiver.checkoutPending=false;receiver.casting=true;
    expect(await test()).toBe(409);
    receiver.casting=false;
    expect(runs).toBe(0);
    expect(await test()).toBe(200);
    await db.castSession.create({data:{roomId:r.id,guestDeviceId:"fake",guestSessionId:randomUUID(),expiresAt:new Date(at+60000)}});
    expect(await test()).toBe(409);
    expect(runs).toBe(1);
  }finally{await app.close();await db.room.deleteMany({where:{roomNumber:room}});await db.$disconnect()}
});

it("requires three distinct rooms at the same failed stage and clears older or interrupted tests",()=>{
  const at=Date.now(), device=(id:string,room:string,step="play",age=0)=>({id,room,live:true,casting:false,test:{ok:false,step,at:at-age}});
  const two=[device("a","1"),device("b","2"),device("c","1"),device("d","3","open"),device("e","4","play",1800000),device("f","5","play",-1000)];
  expect(sharedTestFailures(two,at)).toEqual([]);
  expect(sharedTestFailures([...two,device("g","3")],at)).toMatchObject([{step:"play",rooms:[{room:"1"},{room:"2"},{room:"3"}]}]);
  expect(sharedTestFailures(two.map(d=>device(d.id,d.room,"busy")),at)).toEqual([]);
});

it.skipIf(!url)("counts unique enrolled screens only for the displayed message revision", async()=>{
  const db=localDatabase(),roomNumber=randomUUID().slice(0,8);
  const {hashToken}=await import("../src/guest-services/token.js");
  const token="c".repeat(64), title=randomUUID();
  const {app,tokenFor}=await buildTestApp(a=>registerAnnouncements(a,db));
  try{
    const room=await db.room.create({data:{roomNumber,chromecastIp:"",pairingCode:"2233",pairingCodeUntil:new Date(),
      tvs:{create:{label:"Display",tokenHash:hashToken(token)}}}});
    const row=await db.announcement.create({data:{title,message:"First"}});
    const headers=bearer((await tokenFor("CONTENT_EDITOR")).token);
    const receipt=(version:Date,secret=token)=>app.inject({method:"POST",url:"/api/tv/announcement-receipt",
      headers:{"x-room-tv":secret},payload:{id:row.id,version:version.toISOString()}});
    const count=async()=> (await app.inject({url:"/api/admin/announcements",headers})).json().announcements.find((r:any)=>r.id===row.id).delivery.screens;
    expect((await receipt(row.updatedAt,"")).statusCode).toBe(401);
    await db.roomTv.updateMany({where:{roomId:room.id},data:{resetId:"waiting"}});
    expect((await receipt(row.updatedAt)).statusCode).toBe(403);
    await db.roomTv.updateMany({where:{roomId:room.id},data:{resetId:null}});
    await Promise.all([receipt(row.updatedAt),receipt(row.updatedAt)]);
    expect(await count()).toBe(1);
    const next=await db.announcement.update({where:{id:row.id},data:{message:"Second"}});
    await receipt(row.updatedAt);
    expect(await count()).toBe(0);
    await receipt(next.updatedAt);
    expect(await count()).toBe(1);
    const paused=await db.announcement.update({where:{id:row.id},data:{isActive:false}});
    await receipt(paused.updatedAt);
    expect(await count()).toBe(0);
  }finally{
    await app.close();
    await db.announcement.deleteMany({where:{title}});
    await db.room.deleteMany({where:{roomNumber}});
    await db.$disconnect();
  }
});
