import { describe, expect, test } from "vitest";
import { COUNTRY_SID, Habits, SERVICE_SID, SWEEP_SID, UPLOAD_SID } from "../src/habits.js";

const MB = 1024 * 1024, HOUR = 3_600_000, DAY = 24 * HOUR, MAC = "00:11:22:33:44:55";
const setup = (mac = MAC) => {
  let now = 1_800_000_000_000, network = "port5";
  const h = new Habits(() => now), who = () => ({ mac, network });
  const use = (up: number, service = "tcp 443", country = "AU") => h.look([{ ip: "10.10.40.9", service, country, up }], [], who).map((f) => f.sid);
  const call = (n: number) => h.look([], Array.from({ length: n }, (_, i): [string, string] => ["10.10.40.9", "10.30.0." + i]), who).map((f) => f.sid);
  const learn = (days = 8) => { for (let i = 0; i < days; i++) { use(20 * MB); now += DAY; } };
  return { h, use, call, learn, on: (ms: number) => { now += ms; }, move: (n: string) => { network = n; } };
};

describe("habits of hotel devices", () => {
  test("says nothing while it learns", () => {
    const t = setup(); t.learn(5);
    expect([t.use(900 * MB), t.use(MB, "tcp 6667"), t.use(MB, "tcp 443", "XX"), t.call(200)].flat()).toEqual([]);
  });
  test("reports an upload far above its busiest hour, once", () => {
    const t = setup(); t.learn();
    expect(t.use(90 * MB)).toEqual([]);
    expect(t.use(60 * MB)).toEqual([UPLOAD_SID]);
    expect(t.use(60 * MB)).toEqual([]);
    t.on(HOUR);
    // It was reported, so now it is part of the habit.
    expect(t.use(200 * MB)).toEqual([]);
  });
  test("adds up small amounts within an hour", () => {
    const t = setup(); t.learn();
    expect(Array.from({ length: 60 }, () => t.use(2 * MB)).flat()).toEqual([UPLOAD_SID]);
  });
  test("reports a new service and a new country, once each", () => {
    const t = setup(); t.learn();
    expect(t.use(4096, "tcp 6667")).toEqual([SERVICE_SID]);
    expect(t.use(4096, "tcp 6667")).toEqual([]);
    expect(t.use(20_000, "tcp 443", "XX")).toEqual([COUNTRY_SID]);
    expect(t.use(20_000, "udp 443", "XX")).toEqual([]);
    expect(t.use(100, "tcp 23")).toEqual([]);
  });
  test("a computer that uses many services is not held to them", () => {
    const t = setup();
    for (let d = 0; d < 8; d++) { for (let p = 1; p < 10; p++) t.use(4096, "tcp " + p); t.on(DAY); }
    expect(t.use(4096, "tcp 6667")).toEqual([]);
  });
  test("reports a device that calls many others", () => {
    const t = setup(); t.learn();
    expect(t.call(15)).toEqual([]);
    expect(t.call(60)).toEqual([SWEEP_SID]);
    expect(t.call(90)).toEqual([]);
  });
  test("says at most three things a day about one device", () => {
    const t = setup(); t.learn();
    expect(["tcp 1", "tcp 2", "tcp 3", "tcp 4"].flatMap((s) => t.use(4096, s)).length).toBe(3);
  });
  test("leaves out made-up hardware addresses, and starts again on another network", () => {
    const phone = setup("02:11:22:33:44:55"); phone.learn();
    expect(phone.h.view()).toEqual([]);
    const t = setup(); t.learn(); t.move("vlan130");
    expect(t.use(4096, "tcp 6667")).toEqual([]);
    expect(t.h.view()[0]).toMatchObject({ network: "vlan130", learned: 0 });
  });
  test("survives a restart and a damaged file", () => {
    const t = setup(); t.learn();
    const copy = new Habits(() => 1); copy.load(JSON.parse(JSON.stringify(t.h.save())));
    expect(copy.view()).toHaveLength(1);
    copy.load({ x: 1 }); expect(copy.view()).toEqual([]);
    expect(t.h.forget(MAC)).toBe(true); expect(t.h.forget(MAC)).toBe(false);
  });
});
