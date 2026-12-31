import { registerTvRoom } from "../src/guest-services/room-state.js";
import { hashToken } from "../src/guest-services/token.js";
import { Readable } from "node:stream";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, expect, it } from "vitest";
import { registerIptvGuide } from "../src/iptv/guide.js";
import type { HlsClient } from "../src/iptv/hls-client.js";
import { registerIptvHls } from "../src/iptv/hls-routes.js";
import { registerChannelPackages } from "../src/iptv/packages.js";
import { noHealth, registerIptvRoutes, type ChannelHealth } from "../src/iptv/routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL, db = url ? new PrismaClient({ datasourceUrl: url }) : null!;
const health: ChannelHealth = { ...noHealth, outsideLg: (c) => ({ playsOn: "all", order: [c.source], aac: () => false, convert: () => false }) };
const T = "pkg-test", TV = "10.20.0.5", TV2 = "10.20.0.6";
let app: Awaited<ReturnType<typeof buildTestApp>>["app"], headers: ReturnType<typeof bearer>, suite: string, basic: string;
const clean = async () => {
  await db.room.deleteMany({ where: { roomNumber: { startsWith: T } } }); await db.tvClass.deleteMany({ where: { name: { startsWith: T } } });
  await db.iptvChannel.deleteMany({ where: { name: { startsWith: T } } }); await db.siteConfig.deleteMany({ where: { id: "iptv-packages" } });
};
beforeAll(async () => {
  if (!url) return;
  await clean();
  const cls = (name: string) => db.tvClass.create({ data: { name: `${T} ${name}`, draft: {}, published: { themeId: "x" } } });
  [suite, basic] = (await Promise.all([cls("Suite"), cls("Basic")])).map((c) => c.id);
  await db.room.createMany({ data: [{ roomNumber: T + "1", tvClassId: suite, chromecastIp: "10.0.0.1", pairingCode: "p1", pairingCodeUntil: new Date() }, { roomNumber: T + "2", tvClassId: basic, chromecastIp: "10.0.0.2", pairingCode: "p2", pairingCodeUntil: new Date() }] });
  await db.iptvChannel.createMany({ data: [["News", null], ["Film", "Films"], ["Late", "Adult"]].map(([name, category], i) => ({ number: 9001 + i, name: `${T} ${name}`, kind: "TV" as const, source: `udp://239.8.8.${i + 1}:1234`, category, guideId: "g" + i, isActive: true })) });
  const built = await buildTestApp((a) => {
    registerTvRoom(a, db);
    registerChannelPackages(a, db); registerIptvRoutes(a, db, health); registerIptvGuide(a, db);
    registerIptvHls(a, db, health, { start: async () => "started", stop: async () => {}, fetchFile: async () => ({ status: 200, headers: {}, body: Readable.from(["segment"]) }) } as unknown as HlsClient);
  });
  app = built.app; headers = bearer((await built.tokenFor("CONTENT_EDITOR")).token);
});
afterAll(async () => { if (url) { await clean(); await db.$disconnect(); } });

const save = (payload: object) => app.inject({ method: "PUT", url: "/api/admin/iptv/packages", headers, payload });
type Row = { id: string; name: string; source?: string; locked?: boolean };
const lineup = async (room: string, path = "channels", unlock = "") => ((await app.inject({ url: `/api/iptv/${path}?room=${T}${room}`, remoteAddress: TV, headers: unlock ? { "x-live-unlock": unlock } : {} })).json() as Row[]).filter((c) => c.name.startsWith(T));
const names = (rows: Row[]) => rows.map((c) => c.name.slice(T.length + 1));

it.skipIf(!url)("gives each class its own channels, and needs a PIN before it can lock any", async () => {
  expect(names(await lineup("2"))).toEqual(["News", "Film", "Late"]);
  expect((await save({ hidden: {}, locked: ["Adult"] })).statusCode).toBe(400);
  const res = await save({ hidden: { [basic]: ["FILMS"], gone: ["x"] }, locked: ["Adult"], pin: "2468" });
  expect(res.json()).toMatchObject({ hidden: { [basic]: ["films"] }, locked: ["adult"], pinSet: true });
  expect(res.body).not.toMatch(/2468|scrypt|\$/);
  for (const path of ["channels", "hls/channels"]) {
    expect(names(await lineup("1", path))).toEqual(["News", "Film", "Late"]);
    expect(names(await lineup("2", path))).toEqual(["News", "Late"]);
  }
});
it.skipIf(!url)("keeps a locked channel's address, programmes and stream until the PIN is right", async () => {
  const late = (await lineup("1")).find((c) => c.name.endsWith("Late"))!, film = (await lineup("1")).find((c) => c.name.endsWith("Film"))!;
  expect(late).toMatchObject({ locked: true, source: "" });
  expect(film.source).toBe("udp://239.8.8.2:1234");
  const watch = (unlock = "") => app.inject({ method: "POST", url: "/api/iptv/watch", remoteAddress: TV, payload: { channelId: late.id }, headers: unlock ? { "x-live-unlock": unlock } : {} });
  expect((await watch()).statusCode).toBe(403);
  const unlock = (pin: string, remoteAddress = TV) => app.inject({ method: "POST", url: "/api/iptv/unlock", remoteAddress, payload: { channelId: late.id, pin } });
  expect((await unlock("1111")).statusCode).toBe(403);
  const { token, source } = (await unlock("2468")).json();
  expect(source).toBe("udp://239.8.8.3:1234");
  expect((await watch(token)).statusCode).toBe(200);
  expect((await lineup("1", "channels", token)).find((c) => c.id === late.id)).toMatchObject({ source });
  // Together or one after another, five wrong tries is the end of it, and only for that TV.
  await Promise.all(Array.from({ length: 20 }, () => unlock("0000", TV2)));
  for (let i = 0; i < 5; i++) await unlock("0000", TV2);
  expect((await unlock("2468", TV2)).statusCode).toBe(429);
  // A new PIN ends what the old one opened.
  await save({ hidden: {}, locked: ["Adult"], pin: "13579" });
  expect((await watch(token)).statusCode).toBe(403);
});

it.skipIf(!url)("clears enrolled playback, PIN and cast access between consecutive stays", async () => {
  await save({ hidden: {}, locked: ["Adult"], pin: "13579" });
  const late = (await lineup("1")).find(c => c.name.endsWith("Late"))!;
  const where = { roomNumber: T + "1" }, device = "b".repeat(64);
  const first = await db.room.update({ where, data: { reservationId:"first", guestDisplayName:"Guest one",
    tvs:{create:{label:"Room TV",tokenHash:hashToken(device)}} } });
  const expires = new Date(Date.now() + 60000);
  await db.room.update({where, data:{pairingCodeUntil:expires, castSessions:{create:{
    guestDeviceId:T,guestSessionId:T,stayId:first.stayId,expiresAt:expires
  }}}});
  const post = (stay: string, grant?: string) => app.inject({ method:"POST", remoteAddress:TV,
    url: grant ? "/api/iptv/watch" : "/api/iptv/unlock",
    headers: {"x-room-tv":device,"x-room-stay":stay,...(grant && {"x-live-unlock":grant})},
    payload:{channelId:late.id,...(!grant && {pin:"13579"})} });
  const grant = (await post(first.stayId)).json().token;
  expect(grant).toBeTruthy();
  const segment = (await post(first.stayId,grant)).json().url.replace("index.m3u8","seg1.ts");
  const read = () => app.inject({remoteAddress:TV,url:segment});
  expect((await read()).statusCode).toBe(200);
  const vacant = await db.room.update({where,data:{reservationId:null,guestDisplayName:null}});
  expect(vacant.pairingCodeUntil.getTime()).toBe(0);
  expect(await db.castSession.count({where:{roomId:first.id,status:"ACTIVE"}})).toBe(0);
  expect((await read()).statusCode).toBe(403);
  const second = await db.room.update({where,data:{reservationId:"second",guestDisplayName:"Guest two"}});
  expect((await post(first.stayId,grant)).statusCode).toBe(403);
  expect((await post(second.stayId,grant)).statusCode).toBe(403);
  // A new PIN cannot replace the physical TV's checkout receipt.
  expect((await post(second.stayId)).statusCode).toBe(403);
  const { resetId } = await db.roomTv.findFirstOrThrow({where:{roomId:first.id}});
  expect(resetId).toBeTruthy();
  const receipt = await app.inject({method:"POST",url:"/api/tv/room/reset",remoteAddress:TV,
    headers:{"x-room-tv":device},payload:{resetId}});
  expect(receipt.statusCode).toBe(200);
  const fresh = (await post(second.stayId)).json().token;
  expect(fresh).toBeTruthy();
  expect((await post(second.stayId,fresh)).statusCode).toBe(200);
  expect((await read()).statusCode).toBe(403);
});
