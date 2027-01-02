import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerKept, remindParcels, sameName } from "../src/guest-services/kept-items.js";
import { bearer, buildTestApp } from "./helpers.js";

it("knows a guest by the last name on a parcel, and never by less", () => {
  const ada = { guestDisplayName: "Ms Ada Müller", guestLastName: "Müller" };
  for (const label of ["Muller", "ADA MÜLLER", "Müller, A.", "c/o Ada Müller"]) expect(sameName(label, ada), label).toBe(true);
  for (const label of ["Ada", "Mull", "Mullerson", "", "Ms"]) expect(sameName(label, ada), label).toBe(false);
  expect(sameName("Jan de Vries", { guestDisplayName: null, guestLastName: "de Vries" })).toBe(true);
  expect(sameName("Anna Vries", { guestDisplayName: null, guestLastName: "de Vries" })).toBe(false);
  expect(sameName("Smith", { guestDisplayName: "John Smith", guestLastName: null })).toBe(true);
  expect(sameName("anything", { guestDisplayName: null, guestLastName: null })).toBe(false);
  expect(sameName("王 伟", { guestDisplayName: null, guestLastName: "王" })).toBe(true);
});

const url = process.env.FLEET_SCOPE_TEST_URL;
describe.skipIf(!url)("parcels and found things, on PostgreSQL", () => {
  let db: PrismaClient, t: Awaited<ReturnType<typeof buildTestApp>>, desk: Record<string, string>;
  const tag = "K" + Date.now().toString(36), number = (n: number) => tag + n, HOUR = 3_600_000;
  const req = (method: string, path: string, payload?: object, headers = desk) => t.app.inject({ method: method as "GET", url: path, headers, payload });
  const add = (o: object) => req("POST", "/api/ops/kept", { kind: "parcel", what: tag, ...o });
  const mine = async () => ((await req("GET", "/api/ops/kept")).json() as { what: string; [k: string]: unknown }[]).filter((x) => x.what.startsWith(tag));
  const told = (n: number) => db.roomMessage.findMany({ where: { room: { roomNumber: number(n) } }, orderBy: { sentAt: "asc" } });
  const noon = () => { const d = new Date(); d.setHours(12, 0, 0, 0); return d; };

  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    db = new PrismaClient({ datasourceUrl: url });
    t = await buildTestApp((app) => registerKept(app, db));
    desk = bearer((await t.tokenFor("FRONT_DESK")).token);
  });
  const clear = async () => { await db.keptItem.deleteMany({ where: { what: { startsWith: tag } } }); await db.room.deleteMany({ where: { roomNumber: { startsWith: tag } } }); };
  beforeEach(async () => {
    await clear();
    for (const n of [1, 2]) await db.room.create({ data: { roomNumber: number(n), chromecastIp: "", pairingCode: "0000", pairingCodeUntil: new Date(), ...(n === 1 && { guestDisplayName: "Ada " + tag, guestLastName: tag, reservationId: tag, guestLanguage: "GE" }) } });
  });
  afterAll(async () => { await clear(); await t.app.close(); await db.$disconnect(); });

  it("tells the guest about a parcel, in their language, and keeps who handed it over", async () => {
    expect((await add({ room: number(1), shelf: "Shelf 3" })).statusCode).toBe(201);
    expect(await told(1)).toMatchObject([{ title: "Ein Paket für Sie", sentBy: "Automatic" }]);
    const [p] = await mine();
    expect(p).toMatchObject({ kind: "parcel", shelf: "Shelf 3", room: number(1), guest: "Ada " + tag, left: false, done: null });
    expect((await req("POST", `/api/ops/kept/${p.id}/done`, { outcome: "collected", note: "Signed" })).statusCode).toBe(204);
    expect((await mine())[0]).toMatchObject({ done: { outcome: "collected", note: "Signed", by: expect.any(String) } });
    // Two people at the desk: the first one's record stays.
    expect((await req("POST", `/api/ops/kept/${p.id}/done`, { outcome: "sent", note: "" })).statusCode).toBe(409);
    expect((await req("PUT", `/api/ops/kept/${p.id}`, { kind: "parcel", what: tag, label: "x" })).statusCode).toBe(409);
  });

  it("finds the guest for a parcel that came with a name only, but staff decide", async () => {
    await add({ label: "Ada " + tag });
    const [p] = await mine();
    expect(p).toMatchObject({ room: null, maybe: [number(1)] });
    expect(await told(1)).toEqual([]);
    expect((await req("PUT", `/api/ops/kept/${p.id}`, { kind: "parcel", what: tag, label: p.label, room: number(1) })).statusCode).toBe(204);
    expect(await told(1)).toHaveLength(1);
    // Changing the shelf later doesn't tell them again.
    await req("PUT", `/api/ops/kept/${p.id}`, { kind: "parcel", what: tag, label: p.label, room: number(1), shelf: "Safe" });
    expect(await told(1)).toHaveLength(1);
    expect((await mine())[0]).toMatchObject({ room: number(1), maybe: [], shelf: "Safe" });
  });

  it("follows a guest to another room, and says when they have left", async () => {
    await add({ room: number(1) });
    await db.room.update({ where: { roomNumber: number(1) }, data: { guestDisplayName: null, guestLastName: null, reservationId: null } });
    expect((await mine())[0]).toMatchObject({ room: number(1), guest: null, left: true });
    await db.room.update({ where: { roomNumber: number(2) }, data: { guestDisplayName: "Ada", reservationId: tag } });
    expect((await mine())[0]).toMatchObject({ room: number(2), guest: "Ada", left: false });
    // Editing it where it is now isn't a new guest.
    await req("PUT", `/api/ops/kept/${(await mine())[0].id}`, { kind: "parcel", what: tag, room: number(2), shelf: "Safe" });
    expect(await told(2)).toEqual([]);
  });

  it("reminds once, in the daytime, on the last day of the stay", async () => {
    await add({ room: number(1) });
    await db.keptItem.updateMany({ where: { what: tag }, data: { createdAt: new Date(noon().getTime() - 20 * HOUR) } });
    await db.room.update({ where: { roomNumber: number(1) }, data: { guestDeparture: new Date(noon().getTime() + 48 * HOUR) } });
    await remindParcels(db, noon());
    expect(await told(1)).toHaveLength(1); // two days to go
    await db.room.update({ where: { roomNumber: number(1) }, data: { guestDeparture: new Date(noon().getTime() + 22 * HOUR) } });
    const night = noon(); night.setHours(3);
    await remindParcels(db, night);
    expect(await told(1)).toHaveLength(1);
    await remindParcels(db, noon()); await remindParcels(db, noon());
    expect((await told(1)).map((m) => m.title)).toEqual(["Ein Paket für Sie", "Ihr Paket ist noch hier"]);
  });

  it("never tells the room where something was found", async () => {
    expect((await add({ kind: "found", room: number(1), foundAt: "Under the bed", keepUntil: "2027-01-01" })).statusCode).toBe(201);
    expect(await told(1)).toEqual([]);
    expect((await mine())[0]).toMatchObject({ kind: "found", room: number(1), guest: null, left: false, foundAt: "Under the bed", keepUntil: "2027-01-01", maybe: [] });
  });

  it("refuses what makes no sense, and staff without the right", async () => {
    for (const bad of [{}, { room: number(2) }, { room: "nowhere" + tag }, { what: " ", label: "x" }, { kind: "gift", label: "x" }, { label: "x", keepUntil: "soon" }, { kind: "found" }]) expect((await add(bad)).statusCode, JSON.stringify(bad)).toBeGreaterThanOrEqual(400);
    expect(await mine()).toEqual([]);
    const editor = bearer((await t.tokenFor("CONTENT_EDITOR")).token);
    expect((await req("GET", "/api/ops/kept", undefined, editor)).statusCode).toBe(403);
    expect((await req("GET", "/api/ops/kept", undefined, {})).statusCode).toBe(401);
  });
});
