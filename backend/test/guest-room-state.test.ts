import { TvStandby } from "../src/guest-services/tv-standby.js";
import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { registerTvRoom } from "../src/guest-services/room-state.js";
import { buildTestApp } from "./helpers.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const secret = "c".repeat(64);
const headers = { "x-room-tv": secret };
const stay = "6f1c2a3e-1111-4222-8333-944455556666";

async function setup(roomExtra: object = {}) {
  const room = { id: "r1", roomNumber: "201", isActive: true, guestDisplayName: "Ms Guest", reservationId: null,
    guestDeparture: null, stayId: stay, tvs: [], ...roomExtra };
  const db = {
    roomTv: { findFirst: vi.fn().mockResolvedValue({ id:"tv1" }), findUnique: vi.fn().mockResolvedValue({ id: "tv1", lastSeen: new Date(), room }), updateMany: vi.fn() },
    room: { findUniqueOrThrow: vi.fn().mockResolvedValue(room) },
    requestOption: { findMany: vi.fn().mockResolvedValue([{ id: "o1", title: "Water" }]), findFirst: vi.fn() },
    roomRequest: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null),
      count: vi.fn().mockResolvedValue(0), createMany: vi.fn(), deleteMany: vi.fn() },
    roomMessage: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn(), update: vi.fn() },
    roomOrder: { findMany: vi.fn().mockResolvedValue([]) },
    bookable: { findMany: vi.fn().mockResolvedValue([]) }, booking: { findMany: vi.fn().mockResolvedValue([]) },
    wakeUpCall: { findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn(), deleteMany: vi.fn(), update: vi.fn() },
    guestGroup: { findFirst: vi.fn().mockResolvedValue(null) }, housekeeper: { count: vi.fn().mockResolvedValue(0) },
    survey: { findFirst: vi.fn().mockResolvedValue(null), findUnique: vi.fn() },
    surveyResponse: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn() },
    $queryRaw: vi.fn().mockResolvedValue([{ id: "r1", stayId: stay }]),
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  const standby = new TvStandby();
  const server = await buildTestApp(app => { standby.register(app, db as unknown as PrismaClient); registerTvRoom(app, db as unknown as PrismaClient, undefined, undefined, undefined, standby); });
  const act = (command: object, s = stay) =>
    server.app.inject({ method: "POST", url: "/api/tv/room/actions", headers, payload: { stay: s, command } });
  return { ...server, db, room, act, standby };
}

it("returns the whole room state for a paired TV, only unread messages and an unanswered survey", async () => {
  const { app, db } = await setup();
  const wake = { at: new Date(Date.now() + 3600_000), snoozedUntil: null, answeredAt: null };
  db.wakeUpCall.findUnique.mockResolvedValue(wake);
  db.roomRequest.findMany.mockResolvedValue([{ id: "q1", title: "Water", createdAt: new Date(), doneAt: null, source: "tv" }]);
  db.roomMessage.findMany.mockResolvedValue([{ id: "m1", title: "Hi", body: "Welcome", sentAt: new Date() }]);
  db.survey.findFirst.mockResolvedValue({ id: "s1", title: "Your stay", questions: ["Room?", "Staff?"] });
  const res = await app.inject({ url: "/api/tv/room", headers });
  expect(res.statusCode).toBe(200);
  expect(res.headers["cache-control"]).toBe("no-store");
  const body = res.json();
  expect(body).toMatchObject({ room: "201", occupied: true, stay, options: [{ id: "o1", title: "Water" }],
    requests: [{ id: "q1", source: "tv" }], messages: [{ id: "m1", body: "Welcome" }],
    wakeUp: { state: "upcoming" }, survey: { id: "s1", title: "Your stay", questions: ["Room?", "Staff?"] } });
  expect(body.now).toBeTruthy();
  expect(db.roomMessage.findMany.mock.calls[0][0].where).toEqual({ roomId: "r1", readAt: null });
  expect(db.roomRequest.findMany.mock.calls[0][0]).toMatchObject({ where: { roomId: "r1", createdAt: { gte: expect.any(Date) } },
    orderBy: { createdAt: "desc" }, take: 30 });
  expect(db.surveyResponse.findUnique).toHaveBeenCalledWith({ where: { surveyId_stayKey: { surveyId: "s1", stayKey: sha("s1:" + stay) } } });
  db.surveyResponse.findUnique.mockResolvedValue({ id: "x" });
  db.wakeUpCall.findUnique.mockResolvedValue({ ...wake, answeredAt: new Date(Date.now() - 2 * 3600_000) });
  expect((await app.inject({ url: "/api/tv/room", headers })).json()).toMatchObject({ survey: null, wakeUp: null });
  await app.close();
});

it("returns an empty state for a vacant room, 401 without a valid token, 403 on guest Wi-Fi", async () => {
  const { app, db } = await setup({ guestDisplayName: null });
  expect((await app.inject({ url: "/api/tv/room", headers })).json()).toMatchObject({ room: "201", occupied: false, stay: null,
    options: [], requests: [], messages: [], wakeUp: null, survey: null });
  expect(db.roomRequest.findMany).not.toHaveBeenCalled();
  db.roomTv.findUnique.mockResolvedValue(null);
  const res = await app.inject({ url: "/api/tv/room", headers });
  expect([res.statusCode, res.json().message]).toEqual([401, "Set up this TV."]);
  expect((await app.inject({ url: "/api/tv/room", headers, remoteAddress: "10.10.20.8" })).statusCode).toBe(403);
  expect((await app.inject({ method: "POST", url: "/api/tv/room/actions", headers, remoteAddress: "10.10.20.8",
    payload: { stay, command: { type: "snooze" } } })).statusCode).toBe(403);
  await app.close();
});

const expectError = async (res: { statusCode: number; json: () => { message: string } }, code: number, message: string) =>
  expect([res.statusCode, res.json().message]).toEqual([code, message]);

it("locks the room and refuses an old stay, a vacant room and an unpaired TV", async () => {
  const { app, db, act } = await setup();
  db.roomTv.findUnique.mockResolvedValueOnce(null);
  await expectError(await act({ type: "snooze" }), 401, "Set up this TV.");
  expect((await act({ type: "bogus" })).statusCode).toBe(400);
  db.$queryRaw.mockResolvedValueOnce([{ id: "r1", stayId: "rotated" }]);
  await expectError(await act({ type: "snooze" }), 403, "This stay has ended.");
  expect(db.$queryRaw.mock.calls[0][0].join("?")).toMatch(/FOR UPDATE/);
  db.room.findUniqueOrThrow.mockResolvedValueOnce({ isActive: true, guestDisplayName: null, reservationId: null });
  await expectError(await act({ type: "snooze" }), 403, "Guest services open when you check in.");
  expect(db.wakeUpCall.update).not.toHaveBeenCalled();
  await app.close();
});

it("creates TV requests from active options with caps, a 10-second wait and no duplicates; cancels only open ones", async () => {
  const { app, db, act } = await setup();
  db.requestOption.findFirst.mockResolvedValueOnce(null);
  await expectError(await act({ type: "request", optionId: "gone" }), 400, "Request unavailable.");
  db.requestOption.findFirst.mockResolvedValue({ id: "o1", title: "Water" });
  expect((await act({ type: "request", optionId: "o1" })).json()).toEqual({ ok: true });
  expect(db.requestOption.findFirst).toHaveBeenLastCalledWith({ where: { id: "o1", isActive: true } });
  expect(db.roomRequest.createMany).toHaveBeenCalledWith({ data: [{ roomId: "r1", title: "Water", source: "tv" }], skipDuplicates: true });
  db.roomRequest.findFirst.mockResolvedValueOnce({ createdAt: new Date(Date.now() - 5000) });
  await expectError(await act({ type: "request", optionId: "o1" }), 429, "Please wait before trying again.");
  expect(db.roomRequest.findFirst.mock.calls.at(-1)[0].where).toMatchObject({ roomId: "r1", source: "tv" });
  db.roomRequest.count.mockResolvedValueOnce(10);
  await expectError(await act({ type: "request", optionId: "o1" }), 409, "Too many open requests.");
  expect(db.roomRequest.count).toHaveBeenLastCalledWith({ where: { roomId: "r1", doneAt: null } });
  expect(db.roomRequest.createMany).toHaveBeenCalledTimes(1);
  db.roomRequest.deleteMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
  expect((await act({ type: "cancel", id: "q1" })).statusCode).toBe(200);
  expect(db.roomRequest.deleteMany).toHaveBeenCalledWith({ where: { roomId: "r1", id: "q1", doneAt: null } });
  await expectError(await act({ type: "cancel", id: "q1" }), 409, "This request is no longer pending.");
  await app.close();
});

it("marks the room's own messages read", async () => {
  const { app, db, act } = await setup();
  db.roomMessage.findFirst.mockResolvedValueOnce({ id: "m1", readAt: null }).mockResolvedValueOnce({ id: "m1", readAt: new Date() })
    .mockResolvedValueOnce(null);
  expect((await act({ type: "read", id: "m1" })).statusCode).toBe(200);
  expect(db.roomMessage.findFirst).toHaveBeenCalledWith({ where: { id: "m1", roomId: "r1" } });
  expect(db.roomMessage.update).toHaveBeenCalledWith({ where: { id: "m1" }, data: { readAt: expect.any(Date) } });
  expect((await act({ type: "read", id: "m1" })).statusCode).toBe(200);
  expect(db.roomMessage.update).toHaveBeenCalledTimes(1);
  await expectError(await act({ type: "read", id: "other-room" }), 404, "Message not found.");
  await app.close();
});

it("sets, clears, snoozes and answers the wake-up call", async () => {
  const { app, db, act } = await setup();
  const at = new Date(Date.now() + 3600_000).toISOString();
  expect((await act({ type: "wake", at })).statusCode).toBe(200);
  expect(db.wakeUpCall.upsert.mock.calls[0][0].create).toEqual({ roomId: "r1", at: new Date(at), setBy: "tv" });
  await expectError(await act({ type: "wake", at: new Date(Date.now() - 1000).toISOString() }), 400, "Choose a time within the next day.");
  await expectError(await act({ type: "wake", at: new Date(Date.now() + 27 * 3600_000).toISOString() }), 400, "Choose a time within the next day.");
  expect((await act({ type: "wake", at: null })).statusCode).toBe(200);
  expect(db.wakeUpCall.deleteMany).toHaveBeenCalledWith({ where: { roomId: "r1" } });
  await expectError(await act({ type: "snooze" }), 409, "No wake-up call is ringing.");
  await expectError(await act({ type: "answer" }), 409, "No wake-up call is ringing.");
  const ringing = { roomId: "r1", at: new Date(Date.now() - 60_000), snoozedUntil: null, answeredAt: null };
  db.wakeUpCall.findUnique.mockResolvedValue(ringing);
  expect((await act({ type: "snooze" })).statusCode).toBe(200);
  expect(db.wakeUpCall.update).toHaveBeenLastCalledWith({ where: { roomId: "r1" }, data: { snoozedUntil: expect.any(Date) } });
  expect((await act({ type: "answer" })).statusCode).toBe(200);
  expect(db.wakeUpCall.update).toHaveBeenLastCalledWith({ where: { roomId: "r1" }, data: { answeredAt: expect.any(Date) } });
  db.wakeUpCall.deleteMany.mockClear();
  expect((await act({ type: "wake", at: null })).statusCode).toBe(200);
  expect(db.wakeUpCall.deleteMany).not.toHaveBeenCalled();
  expect(db.wakeUpCall.update).toHaveBeenLastCalledWith({ where: { roomId: "r1" }, data: { answeredAt: expect.any(Date) } });
  await app.close();
});

it("records one anonymous survey answer per stay", async () => {
  const { app, db, act } = await setup();
  db.survey.findUnique.mockResolvedValue({ id: "s1", isActive: true, questions: ["Room?", "Staff?"] });
  expect((await act({ type: "survey", surveyId: "s1", answers: [5, 4] })).statusCode).toBe(200);
  expect(db.surveyResponse.create).toHaveBeenCalledWith({ data: { surveyId: "s1", stayKey: sha("s1:" + stay), answers: [5, 4] } });
  expect((await act({ type: "survey", surveyId: "s1", answers: [5] })).statusCode).toBe(400);
  expect((await act({ type: "survey", surveyId: "s1", answers: [5, 6] })).statusCode).toBe(400);
  expect((await act({ type: "survey", surveyId: "s1", answers: [5, 1.5] })).statusCode).toBe(400);
  db.surveyResponse.findUnique.mockResolvedValueOnce({ id: "x" });
  await expectError(await act({ type: "survey", surveyId: "s1", answers: [5, 4] }), 409, "Already answered.");
  db.survey.findUnique.mockResolvedValueOnce({ id: "s1", isActive: false, questions: ["Room?", "Staff?"] });
  expect((await act({ type: "survey", surveyId: "s1", answers: [5, 4] })).statusCode).toBe(400);
  expect(db.surveyResponse.create).toHaveBeenCalledTimes(1);
  await app.close();
});

it("drops a missed call an hour after it rang", async () => {
  const { app, db } = await setup();
  const rang = (ms: number) => ({ at: new Date(Date.now() - ms - 3600_000), snoozedUntil: new Date(Date.now() - ms), answeredAt: null });
  db.wakeUpCall.findUnique.mockResolvedValue(rang(30 * 60_000));
  expect((await app.inject({ url: "/api/tv/room", headers })).json().wakeUp).toMatchObject({ state: "missed" });
  db.wakeUpCall.findUnique.mockResolvedValue(rang(61 * 60_000));
  expect((await app.inject({ url: "/api/tv/room", headers })).json().wakeUp).toBeNull();
  await app.close();
});

it("answers 503 when the transaction fails unexpectedly", async () => {
  const { app, db, act } = await setup();
  db.$queryRaw.mockRejectedValueOnce(new Error("connection lost"));
  await expectError(await act({ type: "snooze" }), 503, "Could not confirm the change. Check the room and try again.");
  await app.close();
});

it("refuses an oversized action before parsing it", async () => {
  const { act, db } = await setup();
  const res = await act({ type: "survey", surveyId: "s1", answers: Array(5000).fill(0) });
  expect(res.statusCode).toBe(413);
  expect(db.roomTv.findUnique).not.toHaveBeenCalled();
});

it("keeps a deactivated room's TV paired: vacant state, 403 actions, never 401", async () => {
  const { app, act } = await setup({ isActive: false });
  const res = await app.inject({ url: "/api/tv/room", headers });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({ occupied: false, stay: null, requests: [], messages: [], wakeUp: null, survey: null });
  await expectError(await act({ type: "snooze" }), 403, "Guest services open when you check in.");
  await app.close();
});

it("answers 409 when another TV in the room answered the survey at the same moment", async () => {
  const { app, db, act } = await setup();
  db.survey.findUnique.mockResolvedValue({ id: "s1", isActive: true, questions: ["Room?"] });
  db.surveyResponse.create.mockRejectedValueOnce(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));
  await expectError(await act({ type: "survey", surveyId: "s1", answers: [5] }), 409, "Already answered.");
  await app.close();
});

it("passes on what a guest writes, and adds to it while nobody has answered", async () => {
  const { app, db, act } = await setup();
  const requests = db.roomRequest as unknown as Record<string, ReturnType<typeof vi.fn>>;
  requests.update = vi.fn();
  requests.findFirst.mockResolvedValue(null);
  // Control and text-direction characters could disguise a message on the staff's screen.
  expect((await act({ type: "write", text: "  late\u0007 check-out\u202e please " })).statusCode).toBe(200);
  expect(requests.createMany.mock.calls.at(-1)![0].data).toEqual([{ roomId: "r1", title: "Message from the guest", note: "late check-out please", source: "tv" }]);
  requests.findFirst.mockResolvedValue({ id: "q9", note: "late check-out please" });
  expect((await act({ type: "write", text: "1 pm" })).statusCode).toBe(200);
  expect(requests.update).toHaveBeenCalledWith({ where: { id: "q9" }, data: { note: "late check-out please\n1 pm" } });
  requests.findFirst.mockResolvedValue({ id: "q9", note: "x".repeat(990) });
  await expectError(await act({ type: "write", text: "one line too many" }), 409, "Too many open requests.");
  for (const text of ["", "  \u0007 ", "x".repeat(301)]) expect((await act({ type: "write", text })).statusCode).toBe(400);
  await app.close();
});

it("gives an empty room's Samsung TV the order to sleep, never a guest's, and not again after it refused", async () => {
  const { app, room, standby } = await setup(), visit = async (q = "?standby=1") => (await app.inject({ url: "/api/tv/room" + q, headers })).json();
  const say = (payload: object, h: object = headers) => app.inject({ method: "POST", url: "/api/tv/room/standby", headers: h as Record<string, string>, payload });
  await visit();
  expect(standby.ask("999")).toBe(0);
  expect(standby.ask("201")).toBe(1);
  expect((await visit()).standby).toBeUndefined();
  const stayed = room.stayId; (room as { stayId: string | null }).stayId = null; (room as { guestDisplayName?: string | null }).guestDisplayName = null;
  expect((await visit()).standby).toBeUndefined();
  expect(standby.ask("201")).toBe(1);
  const id = (await visit()).standby;
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect((await visit("")).standby).toBeUndefined();
  await visit();
  expect((await say({ id, ok: false }, {})).statusCode).toBe(401);
  expect((await say({ id: "x", ok: false })).statusCode).toBe(400);
  expect((await say({ id, ok: false })).statusCode).toBe(204);
  await visit();
  expect(standby.ask("201")).toBe(0);
  (room as { stayId: string | null }).stayId = stayed;
  await app.close();
});
