import Fastify, { type FastifyInstance } from "fastify";
import sensible from "@fastify/sensible";
import { beforeEach, describe, expect, it } from "vitest";
import { readiness, registerRoomReady, type RoomFacts } from "../src/room-ready.js";

const MIN = 60_000, NOW = 1_800_000_000_000;
const cast = (o: object = {}) => ({ id: "c1", name: "Chromecast", kind: "cast" as const, status: "online", playing: false, standby: true, test: { at: NOW - MIN, ok: true }, ...o });
const facts = (o: Partial<RoomFacts> = {}): RoomFacts => ({ room: "218", occupied: false, left: NOW - 60 * MIN, casting: 0, codes: 0, tablet: NOW - MIN, requests: [], orders: 0, wrong: [], devices: [cast(), { ...cast(), id: "t1", name: "TV", kind: "tv", test: null }], ...o });
const failed = (f: RoomFacts) => readiness(f, NOW).steps.filter((s) => s.ok === false).map((s) => s.id);

describe("whether a room is ready", () => {
  it("is ready when everything was seen to work since the last guest", () => {
    expect(readiness(facts(), NOW)).toMatchObject({ state: "ready", say: "Ready" });
    expect(readiness(facts({ occupied: true }), NOW).state).toBe("guest");
    expect(readiness(facts({ devices: [], tablet: null }), NOW).state).toBe("nothing");
  });
  it("says what a new guest would find wrong, in words", () => {
    expect(failed(facts({ codes: 1 }))).toEqual(["guest"]);
    expect(failed(facts({ devices: [cast({ playing: true })] }))).toEqual(["screen"]);
    expect(failed(facts({ devices: [cast({ test: { at: NOW - MIN, ok: false } })] }))).toEqual(["cast"]);
    expect(failed(facts({ devices: [cast({ status: "offline", seen: NOW - 50 * 60 * MIN })] }))).toEqual(["cast"]);
    expect(failed(facts({ tablet: NOW - 11 * MIN }))).toEqual(["ipad"]);
    expect(failed(facts({ wrong: ["Chromecast 219"] }))).toEqual(["place"]);
    expect(failed(facts({ requests: ["Extra pillow"], orders: 1 }))).toEqual(["jobs"]);
    expect(readiness(facts({ tablet: NOW - 11 * MIN, requests: ["Extra pillow"] }), NOW).say).toBe("The iPad is offline, and 1 more");
  });
  it("doesn't blame a last guest nobody saw leave, as in a meeting room or a hotel that never checks guests in", () => {
    const someone = readiness(facts({ left: null, casting: 1, devices: [cast({ playing: true })] }), NOW);
    expect(someone).toMatchObject({ state: "unchecked", say: "A phone is signed in, but no guest is checked in, and 1 more" });
    expect(someone.steps.slice(0, 2).map((s) => s.ok)).toEqual([null, null]);
  });
  it("never calls a room ready on an old test, and never blames a TV for being off", () => {
    expect(readiness(facts({ devices: [cast({ test: { at: NOW - 61 * MIN, ok: true } })] }), NOW)).toMatchObject({ state: "unchecked", say: "Casting wasn’t tested since the last guest" });
    // Nobody saw a guest leave, so a day is the limit.
    expect(readiness(facts({ left: null, devices: [cast({ test: { at: NOW - 23 * 60 * MIN, ok: true } })] }), NOW).state).toBe("ready");
    expect(readiness(facts({ devices: [cast(), { ...cast({ status: "offline" }), kind: "tv", test: null }] }), NOW).state).toBe("ready");
    // A Chromecast powered by the TV goes off with it.
    expect(readiness(facts({ devices: [cast({ status: "offline", seen: NOW - 60 * MIN, test: null })] }), NOW)).toMatchObject({ state: "unchecked", say: "The Chromecast is off, so casting can’t be tested" });
  });
});

describe("getting a room ready by itself", () => {
  let app: FastifyInstance, now: number, kept: unknown, rooms: RoomFacts[], did: string[], works: boolean, ready: ReturnType<typeof registerRoomReady>;
  const db = { siteConfig: { findUnique: async () => (kept ? { payload: kept } : null), upsert: async ({ create }: { create: { payload: unknown } }) => { kept = create.payload; } } };
  const one = (room: string, o: Partial<RoomFacts> = {}): RoomFacts => facts({ room, occupied: true, left: null, tablet: null, devices: [cast({ id: "c" + room, test: null })], ...o });
  const at = (room: string) => rooms.find((r) => r.room === room)!;
  const go = async (minutes = 1) => { for (let i = 0; i < minutes; i++) { now += MIN; await ready.round(); } };
  beforeEach(() => {
    now = NOW; kept = null; did = []; works = true; rooms = [one("1"), one("2")]; app = Fastify(); app.register(sensible);
    ready = registerRoomReady(app, db as never, {
      facts: async () => rooms,
      clear: async (room) => { did.push("clear " + room); Object.assign(at(room), { codes: 0, casting: 0 }); at(room).devices.forEach((d) => { d.playing = false; }); },
      test: async (id) => { did.push("test " + id); const d = rooms.flatMap((r) => r.devices).find((x) => x.id === id)!; d.test = { at: now, ok: works }; d.standby = false; },
      off: async (room) => { did.push("off " + room); },
      ask: async (room, title) => { did.push(`ask ${room}: ${title}`); },
    }, () => now);
  });

  it("does nothing until it is turned on, and remembers who had a guest", async () => {
    await go(); at("1").occupied = false; await go(20);
    expect(did).toEqual([]);
    expect((await ready.view())!.rooms.find((r) => r.room === "1")).toMatchObject({ state: "unchecked", left: NOW + 2 * MIN });
  });
  it("closes what the guest left open at once, tests casting a little later, and puts the TV back to sleep", async () => {
    await ready.set(true); await go();
    Object.assign(at("1"), { occupied: false, codes: 1 }); at("1").devices[0].playing = true;
    await go(); expect(did).toEqual(["clear 1"]);
    await go(10); expect(did).toEqual(["clear 1", "test c1", "off 1"]);
    await go(60); expect(did).toHaveLength(3);
    expect((await ready.view())!.rooms.find((r) => r.room === "1")).toMatchObject({ state: "ready" });
  });
  it("puts the TV beside a Chromecast to sleep again, and leaves alone one that was on", async () => {
    const tv = (standby: boolean) => cast({ id: "t" + standby, name: "TV", kind: "tv", test: null, standby });
    rooms = [one("1", { devices: [cast({ id: "c1", test: null, standby: false }), tv(true) as never] }), one("2", { devices: [cast({ id: "c2", test: null, standby: false }), tv(false) as never] })];
    await ready.set(true); await go(); rooms.forEach((r) => { r.occupied = false; }); await go(10);
    expect(did).toEqual(["test c1", "test c2", "off 1"]);
  });
  it("leaves the room alone when the next guest arrives first", async () => {
    await ready.set(true); await go(); at("1").occupied = false; await go(); at("1").occupied = true; await go(20);
    expect(did).toEqual([]);
  });
  it("tells staff once, with everything that is wrong, when it can't get it ready", async () => {
    await ready.set(true); await go(); Object.assign(at("1"), { occupied: false, tablet: 1, wrong: ["Chromecast 2"] });
    await go(29); expect(did.filter((d) => d.startsWith("ask"))).toEqual([]);
    await go(40); expect(did.filter((d) => d.startsWith("ask"))).toEqual(["ask 1: Before the next guest: The iPad is offline. Chromecast 2 seems to be plugged into another room"]);
  });
  it("doesn't ask twice about casting, which has its own repair, or about jobs staff already have", async () => {
    works = false; await ready.set(true); await go(); Object.assign(at("1"), { occupied: false, requests: ["Extra pillow"] });
    await go(60); expect(did).toEqual(["test c1", "off 1"]);
  });
  it("catches up after a power cut, a few rooms at a time", async () => {
    rooms = Array.from({ length: 8 }, (_, i) => one(String(i + 1))); await ready.set(true); await go();
    rooms.forEach((r) => { r.occupied = false; }); now += 3 * 60 * MIN;
    await go(6); expect(did.filter((d) => d.startsWith("test"))).toHaveLength(3);
    await go(3); expect(did.filter((d) => d.startsWith("test"))).toHaveLength(8);
  });
});
