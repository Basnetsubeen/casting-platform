import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerCampaigns } from "../src/campaigns.js";
import { registerCastingInsights } from "../src/casting-insights.js";
import { hashToken } from "../src/guest-services/token.js";
import { registerTvRoutes } from "../src/tv/routes.js";
import { PrismaTvStore } from "../src/tv/store.js";
import { bearer, buildTestApp } from "./helpers.js";

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL;

describe.skipIf(!url)("campaigns on PostgreSQL", () => {
  let db: PrismaClient, t: Awaited<ReturnType<typeof buildTestApp>>, editor: Record<string, string>, desk: Record<string, string>;
  const tag = "C" + Date.now().toString(36), token = "7c".repeat(32);
  const req = (method: string, path: string, payload?: object, headers: Record<string, string> = editor) => t.app.inject({ method: method as "GET", url: path, headers, payload });
  const home = async (paired: boolean, room = tag) => (await req("GET", "/api/tv/home?room=" + room, undefined, paired ? { "x-room-tv": token } : {})).json().announcements as { id: string; title: string }[];
  const add = async (extra: object = {}) => (await req("POST", "/api/announcements", { title: "Spa", message: "Half price", ...extra })).json().id as string;
  const row = async (id: string) => (await req("GET", "/api/ops/announcements")).json().campaigns.find((x: { id: string }) => x.id === id);

  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    db = new PrismaClient({ datasourceUrl: url });
    t = await buildTestApp((app) => { app.decorate("tv", new PrismaTvStore(db)); registerTvRoutes(app, db); registerCampaigns(app, db); registerCastingInsights(app, db); });
    editor = bearer((await t.tokenFor("CONTENT_EDITOR")).token); desk = bearer((await t.tokenFor("FRONT_DESK")).token);
    const theme = await t.app.tv.createTheme(tag, { colors: { primary: "#102030", secondary: "#ffffff", tertiary: "#ffffff", background: "#000000", text: "#ffffff" }, font: "system", tileStyle: "rounded" } as never);
    await db.tvTheme.update({ where: { id: theme.id }, data: { published: theme.draft as never } });
    const cls = await t.app.tv.createClass(tag, { themeId: theme.id, showWelcome: true, showClock: true, showWeather: true, showAnnouncements: true, liveTv: "off", tiles: [] } as never);
    await db.tvClass.update({ where: { id: cls.id }, data: { published: cls.draft as never } });
    await db.room.create({ data: { roomNumber: tag, chromecastIp: "", pairingCode: "0000", pairingCodeUntil: new Date(), guestDisplayName: "Ada", reservationId: "R1", guestVip: "GOLD", tvClassId: cls.id, tvs: { create: [{ label: "TV", tokenHash: hashToken(token) }] } } });
  });
  beforeEach(async () => { await db.announcement.deleteMany(); });
  afterAll(async () => {
    await db.announcement.deleteMany(); await db.room.deleteMany({ where: { roomNumber: tag } });
    await db.tvClass.deleteMany({ where: { name: tag } }); await db.tvTheme.deleteMany({ where: { name: tag } });
    await t.app.close(); await db.$disconnect();
  });

  it("a guest campaign reaches the set-up TV and nobody else", async () => {
    const id = await add({ audience: "vip" });
    expect((await home(true)).map((a) => a.id)).toEqual([id]);
    expect(await home(false)).toEqual([]);
    expect((await req("GET", "/api/announcements", undefined, {})).json()).toEqual([]);
  });
  it("counts each stay once, by hour, and who opened it, without a room or a name", async () => {
    const id = await add();
    await home(true); await home(true); await home(false);
    expect(await row(id)).toMatchObject({ state: "showing", reached: 1, opened: 0 });
    expect((await row(id)).hours[new Date().getHours()]).toBe(1);
    expect((await req("POST", "/api/tv/launch", { feature: "menus", campaign: id }, { "x-room-tv": token })).statusCode).toBe(204);
    expect((await row(id)).opened).toBe(1);
    const saved = JSON.stringify(await db.announcementView.findMany());
    const room = await db.room.findUniqueOrThrow({ where: { roomNumber: tag } });
    for (const secret of [tag, "Ada", room.stayId, room.id]) expect(saved).not.toContain(secret);
    // A new guest in the same room counts again.
    await db.room.update({ where: { id: room.id }, data: { stayId: "next-" + tag } });
    // The TV belongs to nobody until it has been wiped for the next guest.
    await home(true);
    expect((await row(id)).reached).toBe(1);
    await db.roomTv.updateMany({ where: { roomId: room.id }, data: { resetId: null } });
    await home(true);
    expect((await row(id)).reached).toBe(2);
  });
  it("an opened campaign that was removed doesn't break the TV", async () => {
    expect((await req("POST", "/api/tv/launch", { feature: "menus", campaign: "gone" }, { "x-room-tv": token })).statusCode).toBe(204);
  });
  it("refuses a campaign that could never show, and staff without the permission", async () => {
    expect((await req("POST", "/api/announcements", { title: "x", message: "y", audience: "rooms" })).json().message).toContain("room");
    expect((await req("POST", "/api/announcements", { title: "x", message: "y", startDate: "2026-12-05T00:00:00Z", endDate: "2026-12-04T00:00:00Z" })).json().message).toContain("end");
    expect((await req("POST", "/api/announcements", { title: "x", message: "y", fromMinute: 60 })).statusCode).toBe(400);
    expect((await req("POST", "/api/announcements", { title: "x", message: "y", imageId: "nope" })).statusCode).toBe(400);
    expect((await req("GET", "/api/ops/announcements", undefined, desk)).statusCode).toBe(403);
    expect((await req("PUT", "/api/announcements/gone", { title: "x", message: "y" })).statusCode).toBe(404);
  });
  it("names the TV classes that hide announcements", async () => {
    const was = await db.tvClass.findUniqueOrThrow({ where: { name: tag } }), hidden = async () => (await req("GET", "/api/ops/announcements")).json().hidden as string[];
    expect(await hidden()).not.toContain(tag);
    await db.tvClass.update({ where: { id: was.id }, data: { published: { ...(was.published as object), showAnnouncements: false } } });
    expect(await hidden()).toContain(tag);
    await db.tvClass.update({ where: { id: was.id }, data: { published: was.published as object } });
  });
  it("changing one keeps its counts, and removing it removes them", async () => {
    const id = await add(); await home(true);
    expect((await req("PUT", "/api/announcements/" + id, { title: "Spa tonight", message: "Half price", days: [1, 2] })).statusCode).toBe(200);
    expect(await row(id)).toMatchObject({ title: "Spa tonight", days: [1, 2], reached: 1 });
    await req("DELETE", "/api/announcements/" + id);
    expect(await db.announcementView.count()).toBe(0);
  });
});
