import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { registerCastPairing } from "../src/cast-pairing.js";
import { registerCastTests } from "../src/cast-tests.js";
import { registerTvRoom } from "../src/guest-services/room-state.js";
import { hashToken } from "../src/guest-services/token.js";
import { PrismaWifiStore, StayEndedError } from "../src/wifi-store.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("requires individual checkout receipts, rejects late Wi-Fi grants and keeps another room online", async () => {
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  const db = new PrismaClient({ datasourceUrl: url });
  const wifi = new PrismaWifiStore(db);
  const tag = randomUUID().slice(0, 8);
  const number = tag + "1", other = tag + "2";
  let now = Date.now();
  const {app, tokenFor} = await buildTestApp(a => {
    a.decorate("pmsStore", {settings: async () => ({welcomeSentence:"Welcome {Name}"})} as never);
    registerTvRoom(a, db);
    registerCastPairing(a, db, {
      castingProxyUrl:"http://127.0.0.1:1", proxySharedSecret:"test", sessionTtlMinutes:10,
      rotateCodeByRoomNumber:async () => { throw Error("unexpected rotation"); },
    });
    registerCastTests(a, db, async () => ({status:503,body:{}}), () => now);
  });
  const screen = (n:string) => (tag + n).padEnd(64, "f");
  const headers = (n:string) => ({"x-room-tv":screen(n)});
  const read = async (n:string) => (await app.inject({url:"/api/tv/room",headers:headers(n)})).json();
  const ack = async (n:string, resetId:string) => (await app.inject({method:"POST",url:"/api/tv/room/reset",headers:headers(n),payload:{resetId}})).statusCode;
  try {
    const staff = bearer((await tokenFor("IT_TECHNICIAN")).token);
    const list = async () => (await app.inject({url:"/api/ops/tv-resets",headers:staff})).json().screens.filter((r:{room:string})=>r.room===number);
    expect((await app.inject({url:"/api/ops/tv-resets"})).statusCode).toBe(401);
    const rooms = await Promise.all([number,other].map((roomNumber,i) => db.room.create({data:{
      roomNumber, chromecastIp:"192.0.2.1", pairingCode:"4242", pairingCodeUntil:new Date(),
      reservationId:"one", guestDisplayName:"Original guest", tvs:{create:(i ? ["3"] : ["1","2"]).map(n=>({label:n,tokenHash:hashToken(screen(n))}))},
    }})));
    const create = (i:number) => wifi.createCodes([randomUUID().slice(0,12)], {kind:"GUEST",planId:tag,createdBy:"test",roomNumber:rooms[i].roomNumber},rooms[i].stayId);
    const [[old],[kept]] = await Promise.all([create(0),create(1)]);
    const where = {roomNumber:number};
    await db.room.update({where,data:{reservationId:null,guestDisplayName:null}});
    expect((await wifi.getCode(old.id))?.revokedAt).toBeTruthy();
    expect((await wifi.getCode(kept.id))?.revokedAt).toBeNull();
    await expect(create(0)).rejects.toBeInstanceOf(StayEndedError);
    await expect(wifi.startSession({codeId:old.id, method:"CODE",mac:"02:00:00:00:00:11",ip:"192.0.2.11",planId:tag,
      startedAt:new Date(),expiresAt:new Date(now+100000),downKbps:500,upKbps:100})).rejects.toBeInstanceOf(StayEndedError);
    const a = await read("1"), b = await read("2");
    expect(a.occupied).toBe(false);
    expect(a.resetId).not.toEqual(b.resetId);
    expect((await read("3")).resetId).toBeUndefined();
    expect(await ack("3",a.resetId)).toBe(409);
    expect(await ack("2",a.resetId)).toBe(409);
    expect(await ack("1",a.resetId)).toBe(200);
    expect(await ack("1",a.resetId)).toBe(409);
    now += 125000;
    const report = await list();
    expect(report).toHaveLength(2);
    expect(report[0]).toMatchObject({label:"2",overdue:true,confirmed:null});
    expect(report[1].confirmed).toBeTruthy();
    expect(JSON.stringify(report)).not.toContain(b.resetId);
    await db.room.update({where,data:{reservationId:"two",guestDisplayName:"Next guest"}});
    expect(await read("2")).toMatchObject({resetId:b.resetId,occupied:false,stay:null,wifi:null,messages:[],orders:[]});
    expect(await read("1")).toMatchObject({occupied:true,canResetCasting:false});
    const welcome = async (n?: string) => (await app.inject({url:"/api/rooms/"+number+"/guest-experience",
      headers:n ? headers(n) : {}})).json();
    for (const n of [undefined,"2","3"]) expect(await welcome(n)).toMatchObject({
      guestDisplayName:null,checkedIn:false,personalizedWelcome:null,cmsFallbackGuestName:null,
    });
    expect(await welcome("1")).toMatchObject({guestDisplayName:"Next guest",personalizedWelcome:"Welcome Next guest"});
    const code = (n="1") => app.inject({url:"/api/rooms/"+number+"/pairing-code",headers:headers(n)});
    const setCode = () => db.room.update({where,data:{pairingCode:"4242",pairingCodeUntil:new Date(Date.now()+60000)}});
    const arriving = await setCode();
    expect((await app.inject({method:"POST",url:"/api/tv/room/actions",headers:headers("2"),payload:{
      stay:arriving.stayId,command:{type:"wake",at:null}
    }})).statusCode).toBe(409);
    expect((await code()).statusCode).toBe(409);
    expect((await app.inject({method:"POST",url:"/api/pair",payload:{
      roomNumber:number,pairingCode:"4242",guestDeviceId:tag
    }})).statusCode).toBe(409);
    expect(await db.castSession.count({where:{roomId:arriving.id}})).toBe(0);
    const next = await wifi.roomGuest(number);
    const [newCode] = await wifi.createCodes([randomUUID().slice(0,12)], {kind:"GUEST",planId:tag,createdBy:"test",roomNumber:number},next!.stayId);
    const delayed = {codeId:newCode.id,method:"CODE" as const,mac:"02:00:00:00:00:12",ip:"192.0.2.12",planId:tag,
      startedAt:new Date(),expiresAt:new Date(now+100000),downKbps:500,upKbps:100};
    await expect(wifi.startSession(delayed,rooms[0].stayId)).rejects.toBeInstanceOf(StayEndedError);
    expect((await wifi.startSession(delayed,next!.stayId)).codeId).toBe(newCode.id);
    await db.room.update({where,data:{reservationId:"three"}});
    expect(await ack("2",b.resetId)).toBe(409);
    expect(await ack("2",(await read("2")).resetId)).toBe(200);
    await setCode();
    expect((await code()).statusCode).toBe(409);
    expect(await ack("1",(await read("1")).resetId)).toBe(200);
    expect((await code("3")).statusCode).toBe(403);
    expect((await code()).json().pairingCode).toBe("4242");
    expect(await read("2")).toMatchObject({occupied:true,canResetCasting:true});
  } finally {
    await db.wifiSession.deleteMany({where:{planId:tag}});
    await db.wifiCode.deleteMany({where:{planId:tag}});
    await db.room.deleteMany({where:{roomNumber:{in:[number,other]}}});
    await app.close();
    await db.$disconnect();
  }
});
