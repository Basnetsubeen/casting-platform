import {localDay} from "../src/wifi.js";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, expect, it } from "vitest";
import { registerIptvPlayback } from "../src/iptv/playback.js";
import { noHealth } from "../src/iptv/routes.js";
import { ChannelViewing, registerChannelViewing } from "../src/iptv/viewing.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL, db = url ? new PrismaClient({ datasourceUrl: url }) : null!, T = "view-test";
const clean = () => db.iptvChannel.deleteMany({ where: { name: { startsWith: T } } });
beforeAll(async () => { if (url) await clean(); });
afterAll(async () => { if (url) { await clean(); await db.$disconnect(); } });

it.skipIf(!url)("adds up tune-ins and minutes by day, at the speed of the clock, and keeps no room or address", async () => {
  let now = Date.parse("2026-12-20T10:00:00Z");
  const viewing = new ChannelViewing(db, () => now);
  const make = (number: number, name: string) => db.iptvChannel.create({ data: { number, name: `${T} ${name}`, kind: "TV", source: `udp://239.7.7.${number - 9100}:1234`, isActive: true } });
  const [news, film, gone] = [await make(9101, "News"), await make(9102, "Film"), await make(9103, "Gone")];
  const { app, tokenFor } = await buildTestApp((a) => { registerIptvPlayback(a, db, noHealth, undefined, viewing); registerChannelViewing(a, db, viewing, () => now); });
  const send = (event: string, channelId: string, remoteAddress = "10.20.0.5") => app.inject({ method: "POST", url: "/api/iptv/playback", remoteAddress, payload: { event, channelId, source: "primary" } });
  await send("started", news.id); await send("started", gone.id);
  for (let i = 0; i < 4; i++) expect((await send("watching", news.id)).statusCode).toBe(204); // four at once count as one
  now += 5 * 60_000;
  await send("watching", news.id); await send("watching", news.id, "10.20.0.6");
  await db.iptvChannel.delete({ where: { id: gone.id } });
  await viewing.flush();
  now += 86_400_000;
  await send("started", news.id);
  await viewing.flush(); await viewing.flush();
  const headers = bearer((await tokenFor("CONTENT_EDITOR")).token);
  const read = async (days: number) => (await app.inject({ url: "/api/admin/iptv/viewing?days=" + days, headers })).json().channels.filter((c: { name: string }) => c.name.startsWith(T)).map((c: { starts: number; minutes: number }) => [c.starts, c.minutes]);
  expect(await read(7)).toEqual([[2, 15], [0, 0]]);
  expect(await read(1)).toEqual([[1, 0], [0, 0]]);
  expect((await app.inject({ url: "/api/admin/iptv/viewing" })).statusCode).toBe(401);
  await db.iptvChannelDay.create({data:{channelId:news.id,day:localDay(new Date(now-9*86400000)),starts:12,minutes:55}});
  const recent=(await app.inject({url:"/api/admin/iptv/viewing?days=1",headers})).json().audience;
  expect(recent.find((entry:{key:string})=>entry.key===news.id)).toMatchObject({prior:{starts:12,seconds:3300,days:1},current:{starts:1,seconds:900,days:1}});
  expect(film.id).toBeTruthy();
  await app.close();
});
