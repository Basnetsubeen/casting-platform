import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { bearer, buildTestApp } from "./helpers.js";
import { deliver, registerHospitality } from "../src/guest-services/hospitality.js";
import { hashToken } from "../src/guest-services/token.js";
import type { Send } from "../src/alerts/email.js";

import { greetingFor } from "../src/guest-services/greetings.js";

it("uses explicit languages before optional market hints and leaves uncertain greetings to the hotel", () => {
  expect(greetingFor("es_JP", false)?.[0]).toContain("¡Hola!");
  expect(greetingFor("NEP", false)?.[0]).toContain("नमस्ते");
  expect(greetingFor("hi-IN", false)?.[1]).toContain("धन्यवाद");
  expect(greetingFor("GE", false)).toEqual(greetingFor("de-DE", false)); // FIAS sends GE for German
  expect(greetingFor("und-JP", false)).toBeUndefined();
  expect(greetingFor("und-JP", true)?.[1]).toContain("ありがとうございました");
  expect(greetingFor("zh-Hant", true)).toEqual(greetingFor("zh-TW", false));
  for (const tag of [null, "", "und-CA", "bad tag", "zz-JP"]) expect(greetingFor(tag,true)).toBeUndefined();
});

it.runIf(process.env.EXPRESS_TEST_DATABASE_URL)("keeps property settings private, notifies each recipient once and confirms departure on vacancy", async () => {
  const url = process.env.EXPRESS_TEST_DATABASE_URL!;
  expect(new URL(url).hostname).toBe("127.0.0.1");
  const schema = "stay_" + randomBytes(8).toString("hex");
  const base = new PrismaClient({ datasourceUrl: url });
  await base.$executeRawUnsafe('CREATE SCHEMA "' + schema + '"');
  const scoped = new URL(url);
  scoped.searchParams.set("schema", schema);
  const db = new PrismaClient({ datasourceUrl: scoped.href });
  const { app, tokenFor } = await buildTestApp(a => registerHospitality(a, db));
  const path = "/api/wifi/express/hotel";
  const admin = bearer((await tokenFor("ADMINISTRATOR")).token);
  const secret = randomBytes(32).toString("hex");
  const greet = () => app.inject({ url: "/api/tv/greeting", headers: { "x-room-tv": secret } });
  try {
    for (const table of ["SiteConfig","Film","MediaGallery","HotelLandingPage","ExpressBill","Room","RoomTv"])
      await db.$executeRawUnsafe('CREATE TABLE "' + table + '" (LIKE public."' + table + '" INCLUDING ALL)');
    await db.$executeRawUnsafe('CREATE TRIGGER express_departure AFTER UPDATE ON "Room" FOR EACH ROW WHEN (OLD."stayId" IS DISTINCT FROM NEW."stayId" AND NEW."reservationId" IS NULL AND NEW."guestDisplayName" IS NULL) EXECUTE FUNCTION public.close_express_stay()');
    const stayId = randomUUID();
    const room = await db.room.create({ data: { roomNumber:"201", stayId, pairingCode:"1234", pairingCodeUntil:new Date(),
      chromecastIp:"192.0.2.1", guestDisplayName:"Test", tvs:{create:{label:"TV", tokenHash:hashToken(secret)}} } });
    const cfg = (await app.inject({ url: path, headers: admin })).json();
    const payload = { ...cfg, hotel:"Bay & Pier", contact:"Desk <100>", address:"2 Bay Street", desk:"reception@example.test", delivery:true };
    const put = (headers = admin, body = payload) => app.inject({ method:"PUT",url:path,headers,payload:body });
    expect((await put(bearer((await tokenFor("FRONT_DESK")).token))).statusCode).toBe(403);
    expect((await put()).statusCode).toBe(400);
    await db.siteConfig.create({ data: { id:"alerts", payload:{ host:"smtp.example.test", security:"tls", from:"hotel@example.test" } } });
    expect((await put(admin,{...payload,arrival:"missing"})).statusCode).toBe(400);
    expect((await put()).statusCode).toBe(200);
    expect((await greet()).json()).toEqual({ hotel:payload.hotel, message:payload.welcome, departure:false,video:"/welcome.mp4" });
    await db.room.update({ where:{id:room.id},data:{guestLanguage:"es-ES"} });
    const localized = (await greet()).json();
    expect(localized.message).toContain("¡Hola!");
    expect(localized.goodbye).toContain("buen viaje");
    expect((await put(admin,{...payload,localize:false})).statusCode).toBe(200);
    expect((await greet()).json().message).toBe(payload.welcome);
    await put();
    const bill = await db.expressBill.create({ data:{roomId:room.id,roomNumber:room.roomNumber,stayId,activeStay:room.id+":"+stayId,
      folio:"F-10",state:"PAID",amountCents:3200,currency:"AUD",createdBy:"desk",paidAt:new Date(),paymentId:"pi_test",
      sessionId:"cs_test_X",guestMail:"QUEUED",deskMail:"QUEUED"} });
    const provider = async () => ({id:bill.sessionId,mode:"payment",client_reference_id:bill.id,livemode:false,amount_total:3200,
      currency:"aud",payment_intent:bill.paymentId,payment_status:"paid",status:"complete",
      expires_at:Math.floor(bill.createdAt.getTime()/1000)+2400,customer_details:{email:"guest@example.test"}});
    const send = vi.fn<Send>(async () => []);
    await Promise.all([deliver(db,bill,provider,send),deliver(db,bill,provider,send)]);
    expect(send).toHaveBeenCalledTimes(2);
    const guest = send.mock.calls.find(([m]) => m.recipients[0] === "guest@example.test")!;
    expect(guest[0].recipients).toHaveLength(1);
    expect(guest[1].html).toContain("Bay &#38; Pier");
    expect(guest[1].text).not.toContain("201 · Folio");
    expect(send.mock.calls.find(([m]) => m.recipients[0] === payload.desk)?.[1].text).toContain("Room 201 · Folio F-10");
    const state = () => db.expressBill.findUniqueOrThrow({where:{id:bill.id}});
    expect(await state()).toMatchObject({checkedOutAt:null,guestMail:"ACCEPTED",deskMail:"ACCEPTED"});
    await db.room.update({ where:{id:room.id},data:{guestDisplayName:null,stayId:randomUUID()} });
    await db.roomTv.updateMany({data:{resetRequestedAt:new Date(), resetId:randomUUID()}});
    expect((await state()).checkedOutAt).toBeTruthy();
    expect((await greet()).json()).toEqual({hotel:payload.hotel,message:payload.farewell,useGoodbye:true,departure:true,video:"/farewell.mp4"});
  } finally {
    await app.close();
    await db.$disconnect();
    await base.$executeRawUnsafe('DROP SCHEMA "' + schema + '" CASCADE');
    await base.$disconnect();
  }
});
