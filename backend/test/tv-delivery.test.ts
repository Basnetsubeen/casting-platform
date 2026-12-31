import { PrismaClient } from "@prisma/client";
import { randomUUID, randomBytes } from "node:crypto";
import { it, expect } from "vitest";
import { buildTestApp } from "./helpers.js";
import { hashToken } from "../src/guest-services/token.js";
import { registerLandingReceipts, displayReport } from "../src/tv/delivery.js";
import { mark } from "../src/fleet/editions.js";

const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("binds each visible landing receipt to its active TV and invalidates old evidence on rollback", async () => {
  const target = new URL(url!);
  expect(target.hostname).toBe("127.0.0.1");
  expect(target.pathname).toBe("/fleet_scope_test");
  const db = new PrismaClient({ datasourceUrl: url });
  const { app } = await buildTestApp(a => registerLandingReceipts(a, db));
  const id = randomUUID(), first = randomBytes(32).toString("hex"), second = randomBytes(32).toString("hex");
  const room = { id, roomNumber: id, chromecastIp: "192.0.2.2", pairingCode:"1234", pairingCodeUntil:new Date() };
  const ref = mark({...room, publication:null}).ref;
  const send = (token: string, revision=1, roomRef=ref) => app.inject({ method:"POST", url:"/api/tv/landing-receipt",
    headers:{"x-room-tv":token}, payload:{revision, ref:roomRef, landingId:null} });
  const report = async () => displayReport(await db.room.findMany({ where:{id}, include:{publication:true,tvs:true} }),Date.now())[0];
  try {
    await db.room.create({ data:{...room, publication:{create:{revision:1}},
      tvs:{create:[first,second].map(token => ({label:"TV", pairedAt:new Date(), tokenHash:hashToken(token)}))} } });
    expect((await send("unknown")).statusCode).toBe(401);
    expect((await send(first,1,"0".repeat(32))).statusCode).toBe(403);
    expect((await send(first)).statusCode).toBe(204);
    expect((await send(first)).statusCode).toBe(204);
    expect(await report()).toMatchObject({total:2,confirmed:1,offline:1});
    await db.roomTv.update({where:{tokenHash:hashToken(second)},data:{resetId:"pending"}});
    expect((await send(second)).statusCode).toBe(409);
    expect(await report()).toMatchObject({confirmed:1,resetting:1});
    await db.roomTv.update({where:{tokenHash:hashToken(second)},data:{resetId:null}});
    expect((await send(second)).statusCode).toBe(204);
    expect(await report()).toMatchObject({confirmed:2});
    await db.roomPublication.update({where:{roomId:id},data:{revision:2}});
    expect((await send(first)).statusCode).toBe(409);
    expect(await report()).toMatchObject({confirmed:0});
    expect((await send(first,2)).statusCode).toBe(204);
    expect(await report()).toMatchObject({confirmed:1});
  } finally {
    await app.close();
    await db.room.deleteMany({where:{id}});
    await db.$disconnect();
  }
});
