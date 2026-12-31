import sensible from "@fastify/sensible";
import Fastify, { type FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { offNow, registerSocketHours, type Hours } from "../src/socket-hours.js";
vi.mock("../src/auth.js", () => ({ requirePermission: () => async () => undefined }));

const hours = (o: Partial<Hours> = {}): Hours => ({ name: "Meeting rooms", on: true, equipment: "s1", sockets: ["gi4", "gi5"], days: [1, 2, 3, 4, 5], from: 22 * 60, to: 6 * 60, ...o });
// 2027-01-04 is a Monday.
const at = (day: number, h: number, m = 0) => new Date(2027, 0, day, h, m);

describe("when a timetable switches sockets off", () => {
  it("runs from the evening into the next morning, and counts the night as the day it started", () => {
    const h = hours();
    expect([at(4, 21, 59), at(4, 22), at(5, 0), at(5, 5, 59), at(5, 6)].map((t) => offNow(h, t))).toEqual([false, true, true, true, false]);
    expect(offNow(h, at(9, 3))).toBe(true); // Friday's night, on Saturday morning.
    expect(offNow(h, at(9, 23))).toBe(false); // Saturday isn't chosen.
    expect(offNow(h, at(4, 3))).toBe(false); // Sunday's night isn't either.
  });
  it("can stay inside one day, last a whole day, and be switched off", () => {
    const lunch = hours({ from: 12 * 60, to: 13 * 60 });
    expect([at(4, 11, 59), at(4, 12), at(4, 13), at(9, 12)].map((t) => offNow(lunch, t))).toEqual([false, true, false, false]);
    const sunday = hours({ days: [0], from: 0, to: 0 });
    expect([at(2, 23, 59), at(3, 0), at(3, 23, 59), at(4, 0)].map((t) => offNow(sunday, t))).toEqual([false, true, true, false]);
    expect(offNow(hours({ on: false }), at(4, 23))).toBe(false);
  });
});

describe("keeping switch sockets to a timetable", () => {
  let app: FastifyInstance, now: Date, kept: unknown, care: ReturnType<typeof registerSocketHours>, sent: string[][], fail: string | null;
  const db = { siteConfig: { findUnique: async () => (kept ? { payload: kept } : null), upsert: async ({ update }: { update: { payload: unknown } }) => { kept = update.payload; } } };
  const read = async () => (await app.inject("/api/ops/socket-hours")).json();
  const put = async (list: unknown, revision?: string) => app.inject({ method: "PUT", url: "/api/ops/socket-hours" + (revision ? "?revision=" + revision : ""), payload: { list } as object });
  beforeEach(() => {
    now = at(4, 23); kept = null; sent = []; fail = null; app = Fastify(); app.register(sensible);
    care = registerSocketHours(app, db as never, async (off) => { if (fail) throw new Error(fail); sent.push(off.map((s) => s.equipment + "/" + s.name)); return { sockets: off.map((s) => ({ ...s, off: s.name !== "gi5", ...(s.name === "gi5" && { why: "It leads to Floor 2." }) })) }; }, () => now);
  });

  it("asks for nothing until there is a timetable", async () => {
    await care.round(); expect(sent).toEqual([]); expect(await read()).toMatchObject({ list: [], sockets: [], problem: null });
  });
  it("acts as soon as it is saved, says what it could not do, and lists every socket once", async () => {
    expect((await put([hours(), hours({ name: "Also", sockets: ["gi4"] })])).statusCode).toBe(200);
    expect(sent).toEqual([["s1/gi4", "s1/gi5"]]);
    expect((await read()).sockets).toEqual([{ equipment: "s1", name: "gi4", off: true }, { equipment: "s1", name: "gi5", off: false, why: "It leads to Floor 2." }]);
    now = at(5, 6); await care.round(); expect(sent.at(-1)).toEqual([]);
  });
  it("gives the sockets back when the last timetable goes, and then falls silent", async () => {
    await put([hours()]); await put([]); expect(sent.at(-1)).toEqual([]);
    const n = sent.length; await care.round(); expect(sent).toHaveLength(n);
  });
  it("keeps trying while a socket could not be given back", async () => {
    await put([hours()]); fail = "The device service did not answer."; expect((await put([])).statusCode).toBe(200);
    expect((await read()).problem).toBe("The device service did not answer.");
    fail = null; await care.round(); expect(sent.at(-1)).toEqual([]); expect((await read()).problem).toBeNull();
  });
  it("refuses what can’t be meant, and a change on top of someone else's", async () => {
    for (const bad of [{ days: [] }, { sockets: [] }, { days: [7] }, { from: 1440 }, { name: " " }, { extra: 1 }, { sockets: ["gi4", "gi4"] }]) expect((await put([{ ...hours(), ...bad }])).statusCode, JSON.stringify(bad)).toBe(400);
    expect((await put(Array.from({ length: 31 }, () => hours()))).statusCode).toBe(400);
    const { revision } = await read(); expect((await put([hours()], revision)).statusCode).toBe(200); expect((await put([], revision)).statusCode).toBe(409);
  });
  it("says nothing when the saved timetable can’t be read, so the sockets come on by themselves", async () => {
    kept = { list: [{ broken: true }] }; await expect(care.round()).rejects.toThrow(); expect(sent).toEqual([]);
  });
});
