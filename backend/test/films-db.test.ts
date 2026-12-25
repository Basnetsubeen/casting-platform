import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerFilms, filmFiles } from "../src/films.js";
import { hashToken } from "../src/guest-services/token.js";
import { PrismaMediaStore } from "../src/media/store.js";
import { registerMediaRoutes } from "../src/media/routes.js";
import { bearer, buildTestApp } from "./helpers.js";

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL;

describe.skipIf(!url)("films on PostgreSQL", () => {
  let db: PrismaClient, t: Awaited<ReturnType<typeof buildTestApp>>, editor: Record<string, string>, desk: Record<string, string>, films: ReturnType<typeof registerFilms>;
  let room: { id: string; stayId: string }, film: string, clock = new Date(), posts = true, pinSet = true;
  const tag = "F" + Date.now().toString(36), video = tag + "v", poster = tag + "p", token = "cd".repeat(32), other = "ce".repeat(32);
  const req = (method: string, path: string, payload?: object, headers: Record<string, string> = editor, remoteAddress = "10.9.0.5") => t.app.inject({ method: method as "GET", url: path, headers, payload, remoteAddress });
  const tv = (method: string, path: string, payload?: object, ip?: string) => req(method, "/api/tv/films" + path, payload, { "x-room-tv": token }, ip);
  const watch = (extra: object = { priceCents: 1299 }, stay = room.stayId) => tv("POST", `/${film}/watch`, { stay, ...extra });
  const body = (extra: object = {}) => ({ title: "Night train", description: "A long one", genre: "Drama", year: 2020, minutes: 95, rating: "M", language: "English", mediaId: video, posterId: poster, priceCents: 1299, hours: 24, locked: false, isActive: true, ...extra });
  const charges = () => db.wifiCharge.findMany({ where: { roomNumber: tag } });

  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    db = new PrismaClient({ datasourceUrl: url });
    const dir = mkdtempSync(join(tmpdir(), "films-"));
    writeFileSync(join(dir, video + ".mp4"), "0123456789"); writeFileSync(join(dir, poster + ".jpg"), "pic");
    t = await buildTestApp((app) => {
      app.decorate("media", new PrismaMediaStore(db)); app.decorate("uploads", {} as never);
      app.decorate("tv", { classes: async () => [], themes: async () => [] } as never);
      registerMediaRoutes(app, { dir, films: () => filmFiles(db) });
      films = registerFilms(app, db, { dir, money: async () => ({ currency: "AUD", posts }), now: () => clock,
        pin: { isSet: async () => pinSet, check: async (_ip, pin) => (pin === "2468" ? null : { status: 403, message: "That PIN isn’t right." }) } });
    });
    editor = bearer((await t.tokenFor("CONTENT_EDITOR")).token); desk = bearer((await t.tokenFor("FRONT_DESK")).token);
    await app().createUploaded({ id: video, title: "file", type: "VIDEO", fileName: "f.mp4", mime: "video/mp4", bytes: 10 });
    await app().createUploaded({ id: poster, title: "pic", type: "IMAGE", fileName: "p.jpg", mime: "image/jpeg", bytes: 3 });
  });
  const app = () => t.app.media;
  const clean = async () => { await db.film.deleteMany({ where: { mediaId: video } }); await db.wifiCharge.deleteMany({ where: { roomNumber: tag } }); await db.room.deleteMany({ where: { roomNumber: tag } }); };
  afterAll(async () => { await clean(); await db.mediaPlaylist?.deleteMany?.({ where: { name: tag } }); await db.mediaGallery.deleteMany({ where: { id: { in: [video, poster] } } }); await t.app.close(); await db.$disconnect(); });
  beforeEach(async () => {
    await clean(); clock = new Date(); posts = true; pinSet = true;
    room = await db.room.create({ data: { roomNumber: tag, chromecastIp: "", pairingCode: "0000", pairingCodeUntil: new Date(), guestDisplayName: "Ada", reservationId: "R1",
      tvs: { create: [{ label: "TV", tokenHash: hashToken(token) }, { label: "Bedroom", tokenHash: hashToken(other) }] } } });
    film = (await req("POST", "/api/admin/films", body())).json().id;
  });

  it("a film's file can't be opened without renting it, but its poster can", async () => {
    expect((await req("GET", "/media/files/" + video, undefined, {})).statusCode).toBe(404);
    expect((await req("GET", "/media/files/" + poster, undefined, {})).statusCode).toBe(200);
    expect((await req("POST", "/api/library/playlists", { name: tag, kind: "VIDEO", itemIds: [video] })).json().message).toContain("film guests rent");
    expect((await req("DELETE", "/api/library/items/" + video)).json().message).toContain("Night train");
  });
  it("two presses at once rent once and bill once, without naming the film", async () => {
    const both = await Promise.all([watch(), watch()]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(await db.filmRental.count({ where: { filmId: film } })).toBe(1);
    const bill = await charges();
    expect(bill).toMatchObject([{ kind: "FILM", planName: "In-room film", areaName: "Films", amountCents: 1299, currency: "AUD", reservationId: "R1", state: "WAITING" }]);
    expect(JSON.stringify(bill)).not.toContain("Night train");
  });
  it("plays only on the TV that opened it, and any part of the file", async () => {
    const { url: at } = (await watch()).json();
    const get = (ip: string, headers = {}) => req("GET", at, undefined, headers, ip);
    expect((await get("10.9.0.6")).statusCode).toBe(404);
    const part = await get("10.9.0.5", { range: "bytes=2-4" });
    expect([part.statusCode, part.body, part.headers["content-range"], part.headers["cache-control"]]).toEqual([206, "234", "bytes 2-4/10", "private, no-store"]);
    expect((await tv("GET", "/stream/nothing")).statusCode).toBe(404);
  });
  it("nothing is billed without the guest agreeing to today's price", async () => {
    expect((await watch({})).statusCode).toBe(409);
    expect((await watch({ priceCents: 999 })).json().message).toContain("price has changed");
    expect(await charges()).toEqual([]);
  });
  it("continues where it stopped on another TV in the room, and ends on time", async () => {
    await watch();
    await tv("PUT", `/${film}/position`, { stay: room.stayId, seconds: 700 });
    const again = await req("POST", `/api/tv/films/${film}/watch`, { stay: room.stayId }, { "x-room-tv": other }, "10.9.0.7");
    expect(again.json()).toMatchObject({ position: 700 });
    expect((await tv("GET", "")).json().films[0].rented.position).toBe(700);
    clock = new Date(+clock + 25 * 3_600_000);
    expect((await tv("GET", "")).json().films[0].rented).toBeNull();
    expect((await watch({})).json().message).toContain("rental has ended");
    expect(await charges()).toHaveLength(1);
  });
  it("the next guest sees nothing, a playing film stops, and the rental forgets the room", async () => {
    const { url: at } = (await watch()).json(), old = room.stayId;
    await db.room.update({ where: { id: room.id }, data: { stayId: "next-" + tag } });
    expect((await req("GET", at, undefined, {})).statusCode).toBe(404);
    expect((await tv("GET", "")).json().films[0].rented).toBeNull();
    expect((await watch({ priceCents: 1299 }, old)).json().message).toBe("This stay has ended.");
    await films.forget();
    expect(await db.filmRental.findMany({ where: { filmId: film } })).toMatchObject([{ roomId: null, stayId: null, priceCents: 1299 }]);
    expect((await req("GET", "/api/admin/films")).json().films.find((f: { id: string }) => f.id === film)).toMatchObject({ rentals: 1, cents: 1299 });
  });
  it("a locked film asks for the PIN each time, before anything is billed", async () => {
    await req("PUT", "/api/admin/films/" + film, body({ locked: true }));
    expect((await watch()).statusCode).toBe(403);
    expect((await watch({ priceCents: 1299, pin: "1111" })).statusCode).toBe(403);
    expect(await charges()).toEqual([]);
    expect((await watch({ priceCents: 1299, pin: "2468" })).statusCode).toBe(200);
    expect((await watch({})).statusCode).toBe(403);
    pinSet = false;
    expect((await req("PUT", "/api/admin/films/" + film, body({ locked: true }))).json().message).toContain("Set a PIN");
  });
  it("a free film is never billed, and a price the PMS can't take goes to the front desk", async () => {
    await req("PUT", "/api/admin/films/" + film, body({ priceCents: 0 }));
    expect((await watch({ priceCents: 0 })).statusCode).toBe(200);
    expect(await charges()).toEqual([]);
    await db.filmRental.deleteMany({ where: { filmId: film } }); await req("PUT", "/api/admin/films/" + film, body()); posts = false;
    await watch();
    expect(await charges()).toMatchObject([{ state: "MANUAL" }]);
  });
  it("hiding a film keeps it for the guest who paid, and it can't be removed under them", async () => {
    await watch();
    await req("PUT", "/api/admin/films/" + film, body({ isActive: false }));
    expect((await tv("GET", "")).json().films).toHaveLength(1);
    expect((await watch({})).statusCode).toBe(200);
    expect((await req("DELETE", "/api/admin/films/" + film)).statusCode).toBe(409);
    await db.filmRental.deleteMany({ where: { filmId: film } });
    expect((await tv("GET", "")).json().films).toEqual([]);
    expect((await watch()).json().message).toContain("no longer available");
  });
  it("needs a paired TV, a guest and the right staff role", async () => {
    expect((await req("GET", "/api/tv/films", undefined, {})).statusCode).toBe(401);
    expect((await req("GET", "/api/admin/films", undefined, desk)).statusCode).toBe(403);
    await db.room.update({ where: { id: room.id }, data: { guestDisplayName: null, reservationId: null } });
    expect((await tv("GET", "")).json()).toEqual({ stay: null, currency: null, films: [] });
    expect((await watch()).statusCode).toBe(409);
  });
});
