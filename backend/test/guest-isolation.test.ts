import { expect, it, vi } from "vitest";
import { buildTestApp } from "./helpers.js";
import { registerCastPairing } from "../src/cast-pairing.js";
import { GuestIsolation } from "../src/guest-isolation.js";
import { Tickets } from "../src/iptv/tickets.js";
import { AlertEngine } from "../src/alerts/engine.js";

function setup() {
  const rooms = ["201", "202"].map((id, i) => ({ id, roomNumber: id, stayId: id+"stay", isActive: true, chromecastIp: "192.0.2."+(i+1) }));
  const wifi = rooms.map((r,i) => ({ id: r.id+"wifi", mac:"00:00:00:00:00:0"+i, ip:"10.10.20."+(i+2),
    codeId:r.id+"code", expiresAt:new Date(Date.now()+60000) }));
  const codes = rooms.map((r,i) => ({id:wifi[i].codeId,roomNumber:r.id, stayId:r.stayId}));
  const screens = rooms.map(r => ({ id:r.id+"tv",roomId:r.id }));
  const casts = rooms.map((r,i) => ({id:r.id+"cast", roomId:r.id, stayId:r.stayId, receiver:r.chromecastIp, wifiSessionId:wifi[i].id}));
  const leases = new Map(wifi.map(s => [s.ip,s.mac]));
  const events: unknown[] = [];
  const table = (rows: unknown[]) => ({findMany:async () => rows, updateMany:vi.fn()});
  const db = {room:table(rooms), wifiSession:table(wifi), wifiCode:table(codes), roomTv:table(screens), castSession:table(casts),
    auditEvent:{...table(events),create:async ({data}:{data:unknown}) => events.push(data)}, $transaction:(jobs:Promise<unknown>[]) => Promise.all(jobs)};
  const app = {portal:{guestLeases:vi.fn(async () => leases),lookup:async (ip:string)=>leases.get(ip)},
    wifi:{activeByMac:async (mac:string)=>wifi.find(s=>s.mac===mac), getCode:async(id:string)=>codes.find(c=>c.id===id),
      roomGuest:async(id:string)=>rooms.find(r=>r.id===id)},reconciler:{kick:vi.fn()},log:{error:vi.fn()}};
  const tickets = new Tickets();
  const keys = wifi.map((s,i) => tickets.issue("news",s.ip,true,undefined,undefined,{room:rooms[i].id,wifiSessionId:s.id}));
  const guard = new GuestIsolation(app as never,db as never);
  return {guard,db,app,rooms,wifi,codes,screens,leases,events,tickets,keys};
}

it("blocks a different room or a replayed phone grant without disabling the real guest", async () => {
  const {guard,wifi,db,events} = setup();
  expect(await guard.binding(wifi[0].ip,"201",false)).toEqual({wifiSessionId:wifi[0].id});
  expect(await guard.binding(wifi[0].ip,"202",false)).toBeNull();
  expect(await guard.binding(wifi[1].ip,"201",false,wifi[0].id)).toBeNull();
  expect(await guard.binding(wifi[0].ip,"meeting",true)).toBeTruthy();
  expect(db.wifiSession.updateMany).not.toHaveBeenCalled();
  expect(events).toHaveLength(2);
});

it("contains a changed lease across all three services and immediately alerts once", async () => {
  const {guard,app,db,leases,wifi,tickets,keys,events} = setup();
  leases.set(wifi[0].ip,wifi[1].mac);
  const result = await guard.check(tickets,Date.now());
  expect(db.wifiSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:{id:{in:["201wifi"]},endedAt:null}}));
  expect(db.castSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:{id:{in:["201cast"]},status:"ACTIVE"}}));
  expect(app.reconciler.kick).toHaveBeenCalledOnce();
  expect(tickets.check(keys[0],wifi[0].ip)).toBeNull();
  expect(tickets.check(keys[1],wifi[1].ip)).toBeTruthy();
  expect(new AlertEngine().step(result,[],new Date())).toContainEqual(expect.objectContaining({type:"open",condition:expect.objectContaining({key:"isolation:lease"})}));
  const count = events.length;
  await guard.check(tickets,Date.now());
  expect(events).toHaveLength(count);
  expect(JSON.stringify([events,result])).not.toMatch(/10\.10|00:00|201wifi|201code|201stay/);
});

it("finds conflicting receivers and a moved screen even without a viewer request", async () => {
  const {guard,rooms,screens,tickets} = setup();
  rooms[1].chromecastIp = rooms[0].chromecastIp;
  screens[0].roomId = "202";
  const key = tickets.issue("news","192.0.2.50",false,undefined,undefined,{room:"201",tvId:"201tv",stayId:"201stay"});
  const result = await guard.check(tickets,Date.now());
  expect(tickets.viewer(key)).toBeUndefined();
  expect(result.conditions.map(c=>c.key)).toEqual(expect.arrayContaining(["isolation:receiver","isolation:playback"]));
});

it("reports a missing lease source without denying healthy guests and still revokes stale codes", async () => {
  const {guard,app,db,codes,tickets} = setup();
  app.portal.guestLeases.mockRejectedValue(Error());
  expect((await guard.check(tickets,Date.now())).conditions[0].key).toBe("isolation:dhcp");
  expect(app.reconciler.kick).not.toHaveBeenCalled();
  codes[0].stayId = "past";
  await guard.check(tickets,Date.now());
  expect(db.wifiCode.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:{id:{in:["201code"]},revokedAt:null}}));
});

it("reconciles concurrent assignments by immutable session id and keeps the newest",async()=>{
  const {wifi,leases,tickets,db,guard} = setup();
  leases.clear();
  wifi[1].ip=wifi[0].ip;
  const result=await guard.check(tickets,Date.now());
  expect(result.conditions.map(c=>c.key)).toContain("isolation:overlap");
  expect(db.wifiSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:{id:{in:["202wifi"]},endedAt:null}}));
});

it("runs the pairing and proxy routes with two Wi-Fi identities and the same TV code",async()=>{
  const {wifi,rooms,db,guard} = setup();
  const create = vi.fn();
  const store = {...db,
    room:{findFirst:async({where}:{where:{roomNumber:string}})=>({...rooms.find(r=>r.roomNumber===where.roomNumber),tvs:[],pairingCodeUntil:new Date(Date.now()+60000)})},
    castSession:{create,updateMany:vi.fn(),findFirst:async()=>({id:"test"}),findUnique:async()=>({
      ...create.mock.calls[0][0].data,status:"ACTIVE",room:rooms[0],
    })}};
  const {app} = await buildTestApp(a=>{
    a.decorate("isolation",guard);
    registerCastPairing(a,store as never,{sessionTtlMinutes:30,castingProxyUrl:"http://127.0.0.1:1",proxySharedSecret:"server-test",
      rotateCodeByRoomNumber:async()=>{throw Error("unexpected rotation");}});
  });
  const proxy=vi.fn(async()=>new Response("{}"));
  vi.stubGlobal("fetch",proxy);
  const pair=(roomNumber:string)=>app.inject({method:"POST",url:"/api/pair",remoteAddress:wifi[0].ip,
    payload:{roomNumber,pairingCode:"9876",guestDeviceId:"phone"}});
  try {
    // Mimic the database's exclusion of the current room.
    db.room.findMany=async()=>[];
    expect((await pair("202")).statusCode).toBe(403);
    expect(create).not.toHaveBeenCalled();
    const res=await pair("201");
    expect(res.statusCode).toBe(201);
    const {proxyToken,guestSessionId}=res.json();
    const auth=(ip:string,source="127.0.0.1")=>app.inject({url:"/api/sessions/"+guestSessionId+"/authorize-proxy",remoteAddress:source,
      headers:{authorization:"Bearer "+proxyToken,"x-guest-device-id":"phone","x-proxy-secret":"server-test","x-cast-client-ip":ip}});
    expect((await auth(wifi[0].ip)).statusCode).toBe(200);
    expect((await auth(wifi[1].ip)).statusCode).toBe(403);
    expect((await auth(wifi[0].ip,wifi[1].ip)).statusCode).toBe(403);
    expect((await auth(wifi[0].ip)).statusCode).toBe(200);
    proxy.mockImplementationOnce(async()=>{
      wifi[0].id="new-session";
      return new Response("{}");
    });
    expect((await pair("201")).statusCode).toBe(503);
    expect(store.castSession.updateMany).toHaveBeenCalledOnce();
  } finally {vi.unstubAllGlobals();await app.close();}
});
