import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { registerGuestStaffRoutes } from "../src/guest-services/staff-routes.js";
import { bearer, buildTestApp } from "./helpers.js";

const room = { id: "r1", roomNumber: "201", isActive: true, guestDisplayName: "Ms Guest", reservationId: null, guestDeparture: null };
const vacant = { ...room, id: "r2", roomNumber: "202", guestDisplayName: null };

async function setup() {
  const db = {
    room: { findUnique: vi.fn().mockResolvedValue(room), findMany: vi.fn().mockResolvedValue([room, vacant]) },
    requestOption: { findMany: vi.fn().mockResolvedValue([{ id: "o1", title: "Water", sortOrder: 0, isActive: true }]),
      findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: "o2" }),
      update: vi.fn().mockResolvedValue({ id: "o1" }), deleteMany: vi.fn() },
    roomMessage: { create: vi.fn().mockResolvedValue({ id: "m1" }), createMany: vi.fn().mockResolvedValue({ count: 1 }),
      findMany: vi.fn().mockResolvedValue([{ id: "m1", title: "Hi", body: "Welcome", sentBy: "x", sentAt: new Date(), readAt: null }]) },
    wakeUpCall: { findMany: vi.fn().mockResolvedValue([]), updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      upsert: vi.fn(), findUnique: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    survey: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: "s2" }),
      update: vi.fn().mockResolvedValue({ id: "s1" }), updateMany: vi.fn() },
    surveyResponse: { findMany: vi.fn().mockResolvedValue([]) },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  const server = await buildTestApp(app => registerGuestStaffRoutes(app, db as unknown as PrismaClient));
  const editor = bearer((await server.tokenFor("CONTENT_EDITOR")).token);
  const desk = bearer((await server.tokenFor("FRONT_DESK")).token);
  return { ...server, db, editor, desk };
}

const msg = (res: { statusCode: number; json: () => { message: string } }) => [res.statusCode, res.json().message];

it("manages request options with content.manage", async () => {
  const { app, db, editor, desk } = await setup();
  const list = await app.inject({ url: "/api/ops/request-options", headers: editor });
  expect(list.headers["cache-control"]).toBe("no-store");
  expect(list.json()).toEqual([{ id: "o1", title: "Water", sortOrder: 0, isActive: true }]);
  expect((await app.inject({ url: "/api/ops/request-options", headers: desk })).statusCode).toBe(403);
  const post = (title: unknown) => app.inject({ method: "POST", url: "/api/ops/request-options", headers: editor, payload: { title } });
  expect((await post("x".repeat(61))).statusCode).toBe(400);
  expect((await post("")).statusCode).toBe(400);
  expect((await post("Towels")).statusCode).toBe(200);
  expect(db.requestOption.create.mock.calls[0][0].data.title).toBe("Towels");
  db.requestOption.create.mockRejectedValueOnce({ code: "P2002" });
  expect(msg(await post("Towels"))).toEqual([409, "That request already exists."]);
  const put = await app.inject({ method: "PUT", url: "/api/ops/request-options/o1", headers: editor, payload: { sortOrder: 3, isActive: false } });
  expect(put.statusCode).toBe(200);
  expect(db.requestOption.update).toHaveBeenCalledWith({ where: { id: "o1" }, data: { sortOrder: 3, isActive: false } });
  expect((await app.inject({ method: "DELETE", url: "/api/ops/request-options/o1", headers: editor })).statusCode).toBe(204);
  expect(db.requestOption.deleteMany).toHaveBeenCalledWith({ where: { id: "o1" } });
  await app.close();
});

it("sends room messages with guests.manage, validating and refusing vacant rooms", async () => {
  const { app, db, editor, desk, tokenFor } = await setup();
  const post = (url: string, payload: object, headers = desk) => app.inject({ method: "POST", url, headers, payload });
  expect((await post("/api/ops/rooms/201/messages", { title: "Hi", body: "x" }, editor)).statusCode).toBe(403);
  expect((await post("/api/ops/rooms/201/messages", { title: "x".repeat(61), body: "x" })).statusCode).toBe(400);
  expect((await post("/api/ops/rooms/201/messages", { title: "Hi", body: "x".repeat(501) })).statusCode).toBe(400);
  expect((await post("/api/ops/rooms/201/messages", { title: "Hi", body: "Welcome" })).statusCode).toBe(200);
  const sentBy = db.roomMessage.create.mock.calls[0][0].data;
  expect(sentBy).toMatchObject({ roomId: "r1", title: "Hi", body: "Welcome", sentBy: expect.stringMatching(/^front_desk-/) });
  db.room.findUnique.mockResolvedValueOnce(vacant);
  expect(msg(await post("/api/ops/rooms/202/messages", { title: "Hi", body: "x" }))).toEqual([404, "Room unavailable."]);
  db.room.findUnique.mockResolvedValueOnce(null);
  expect((await post("/api/ops/rooms/999/messages", { title: "Hi", body: "x" })).statusCode).toBe(404);
  const all = await post("/api/ops/messages/occupied", { title: "Notice", body: "Pool closed" });
  expect(all.json()).toEqual({ sent: 1 });
  expect(db.roomMessage.createMany.mock.calls[0][0].data).toEqual([expect.objectContaining({ roomId: "r1", title: "Notice" })]);
  db.room.findMany.mockResolvedValueOnce([vacant]);
  expect(msg(await post("/api/ops/messages/occupied", { title: "Notice", body: "x" }))).toEqual([409, "No occupied rooms."]);
  const list = await app.inject({ url: "/api/ops/rooms/201/messages", headers: desk });
  expect(list.json()[0]).toMatchObject({ id: "m1", readAt: null });
  expect(db.roomMessage.findMany).toHaveBeenCalledWith({ where: { roomId: "r1" }, orderBy: { sentAt: "desc" }, take: 20 });
  void tokenFor;
  await app.close();
});

it("lists, sets, clears and handles wake-up calls", async () => {
  const { app, db, desk, editor } = await setup();
  const t = (min: number) => new Date(Date.now() + min * 60_000);
  const call = (roomNumber: string, at: Date, extra: object = {}) =>
    ({ roomId: roomNumber, room: { roomNumber }, at, setBy: "tv", snoozedUntil: null, answeredAt: null, handledAt: null, ...extra });
  db.wakeUpCall.findMany.mockResolvedValue([call("201", t(60)), call("202", t(-30)), call("203", t(-30), { handledAt: new Date() }),
    call("204", t(-30), { answeredAt: new Date() })]);
  const res = await app.inject({ url: "/api/ops/wake-ups", headers: desk });
  expect(res.headers["cache-control"]).toBe("no-store");
  expect(res.json().upcoming.map((r: { room: string; state: string }) => [r.room, r.state])).toEqual([["201", "upcoming"]]);
  expect(res.json().missed.map((r: { room: string }) => r.room)).toEqual(["202"]);
  expect(Object.keys(res.json().missed[0]).sort()).toEqual(["at", "room", "setBy", "snoozedUntil", "state"]);
  expect((await app.inject({ url: "/api/ops/wake-ups", headers: editor })).statusCode).toBe(403);
  const put = (at: unknown) => app.inject({ method: "PUT", url: "/api/ops/rooms/201/wake-up", headers: desk, payload: { at } });
  expect(msg(await put(t(60 * 30).toISOString()))).toEqual([400, "Choose a time within the next day."]);
  expect((await put("nonsense")).statusCode).toBe(400);
  expect((await put(t(60).toISOString())).statusCode).toBe(204);
  expect(db.wakeUpCall.upsert.mock.calls[0][0].create).toMatchObject({ roomId: "r1", setBy: "staff" });
  db.wakeUpCall.findUnique.mockResolvedValue(null);
  expect((await put(null)).statusCode).toBe(204);
  expect(db.wakeUpCall.deleteMany).toHaveBeenCalledWith({ where: { roomId: "r1" } });
  const handled = () => app.inject({ method: "POST", url: "/api/ops/rooms/201/wake-up/handled", headers: desk });
  expect((await handled()).statusCode).toBe(204);
  expect(db.wakeUpCall.updateMany.mock.calls[0][0]).toMatchObject({ where: { roomId: "r1" }, data: { handledAt: expect.any(Date) } });
  db.wakeUpCall.updateMany.mockResolvedValueOnce({ count: 0 });
  expect(msg(await handled())).toEqual([404, "No wake-up call."]);
  db.room.findUnique.mockResolvedValueOnce(vacant);
  expect(msg(await put(t(60).toISOString()))).toEqual([404, "Room unavailable."]);
  expect(db.wakeUpCall.upsert).toHaveBeenCalledTimes(1);
  await app.close();
});

it("reads survey results for the current survey and versions it when questions change", async () => {
  const { app, db, editor, desk } = await setup();
  expect((await app.inject({ url: "/api/ops/survey", headers: desk })).statusCode).toBe(403);
  expect((await app.inject({ url: "/api/ops/survey", headers: editor })).json()).toEqual({ survey: null, results: { responses: 0, averages: [] } });
  const current = { id: "s1", title: "Your stay", questions: ["Room?", "Staff?", "Food?"], isActive: true, createdAt: new Date() };
  db.survey.findFirst.mockResolvedValue(current);
  db.surveyResponse.findMany.mockResolvedValue([{ answers: [5, 4, 0] }, { answers: [4, 4, 0] }]);
  const res = await app.inject({ url: "/api/ops/survey", headers: editor });
  expect(res.json()).toEqual({ survey: { id: "s1", title: "Your stay", questions: current.questions, isActive: true },
    results: { responses: 2, averages: [4.5, 4, null] } });
  const where = db.surveyResponse.findMany.mock.calls.at(-1)![0].where;
  expect(where.surveyId).toBe("s1");
  expect(Date.now() - where.createdAt.gte.getTime()).toBeGreaterThan(29.9 * 86400_000);
  const put = (payload: object) => app.inject({ method: "PUT", url: "/api/ops/survey", headers: editor, payload });
  expect((await put({ title: "T", questions: ["a", "b", "c", "d", "e", "f"], isActive: true })).statusCode).toBe(400);
  expect((await put({ title: "T", questions: [], isActive: true })).statusCode).toBe(400);
  expect((await put({ title: "Your stay 2", questions: current.questions, isActive: false })).statusCode).toBe(200);
  expect(db.survey.update).toHaveBeenCalledWith({ where: { id: "s1" }, data: { title: "Your stay 2", isActive: false } });
  expect(db.survey.create).not.toHaveBeenCalled();
  expect((await put({ title: "New", questions: ["Room?"], isActive: true })).statusCode).toBe(200);
  expect(db.survey.updateMany).toHaveBeenCalledWith({ where: { isActive: true }, data: { isActive: false } });
  expect(db.survey.create).toHaveBeenCalledWith({ data: { title: "New", questions: ["Room?"], isActive: true } });
  await app.close();
});
