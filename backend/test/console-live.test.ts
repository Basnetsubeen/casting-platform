import { describe, expect, it } from "vitest";
import { gather } from "../../cms/app/lib/events.js";
import { asks, findDevices, headline, services, stateAt, type Cause, type Found } from "../../cms/app/lib/live.js";

const cause = (o: Partial<Cause>): Cause => ({ id: "x", kind: "alert", product: "system", level: "high", title: "T", sure: "likely", why: [], not: [], devices: [], rooms: [], since: null, steps: [], changes: [], explains: 1, ...o });
const found = (o: Partial<Found> = {}): Found => ({ at: 0, cases: [], problems: 0, quiet: 0, missing: [], assistant: false, lines: [{ id: "a", name: "A", state: "up", lost: 0, ms: 9, usual: 9 }], equipment: [{ id: "s", name: "S", kind: "switch", status: "online", since: null }], ...o });
const light = (f: Found, id: string) => services(f).find((s) => s.id === id)?.state;

describe("the first sentence", () => {
  it("says how much one cause explains, and never claims health for what couldn’t be read", () => {
    expect(headline(found())).toBe("Everything that was checked is working");
    expect(headline(found({ missing: ["Internet lines"] }))).toBe("No problems found in what could be read");
    expect(headline(found({ problems: 24, cases: [cause({ explains: 20 }), cause({}), cause({ explains: 3 })] }))).toBe("One cause explains 20 of 24 problems");
    expect(headline(found({ problems: 24, cases: [cause({ explains: 8 }), cause({ explains: 7 }), cause({ explains: 5 }), cause({ explains: 4 })] }))).toBe("Two causes explain 15 of 24 problems");
    expect(headline(found({ problems: 2, cases: [cause({}), cause({})] }))).toBe("2 things need attention");
    expect(headline(found({ problems: 5, cases: [cause({ explains: 5 })] }))).toBe("One cause explains all 5 problems");
  });
});
describe("a light for each service", () => {
  it("shows a stopped switch on the network and on casting", () => {
    const f = found({ equipment: [{ id: "s", name: "S", kind: "switch", status: "offline", since: 1 }], cases: [cause({ kind: "equipment", product: "gateway", devices: [{ id: "d", name: "Room 1 Chromecast", room: "1", status: "offline" }] })] });
    expect([light(f, "network"), light(f, "casting"), light(f, "tv"), light(f, "internet")]).toEqual(["bad", "bad", "ok", "ok"]);
  });
  it("never shows unknown as working, and leaves out what this role can’t see", () => {
    expect(light(found({ lines: [{ id: "a", name: "A", state: "unknown", lost: null, ms: null, usual: null }] }), "internet")).toBe("none");
    expect(light(found({ equipment: [] }), "network")).toBe("none");
    expect(services(found({ lines: null, equipment: null })).map((s) => s.id)).toEqual(["casting", "tv", "security"]);
  });
});
describe("an earlier moment", () => {
  const ev = (at: number, kind: "device.offline" | "device.online", id = "d") => ({ at, kind, device: { id } });
  it("undoes everything that happened since", () => {
    const at = (t: number) => stateAt([{ id: "d", up: false }, { id: "e", up: null }], [ev(10, "device.offline"), ev(20, "device.online"), ev(30, "device.offline"), ev(15, "device.offline", "gone")], t);
    expect([5, 10, 19, 20, 29, 30].map((t) => at(t).get("d"))).toEqual([true, false, false, true, true, false]);
    expect(at(5).get("e")).toBeNull();
    expect(at(5).has("gone")).toBe(false);
  });
});
it("tells a question from a page name, and finds rooms and devices", () => {
  expect(["why is room 214 slow", "is casting ok", "What is wrong?", "room 214 has no picture"].map(asks)).toEqual([true, true, true, true]);
  expect(["Channels", "guest wi-fi", "214"].map(asks)).toEqual([false, false, false]);
  const d = [{ id: "a", name: "Room 214 TV", roomNumber: "214", ip: "10.0.0.1" }, { id: "b", name: "Room 214 Chromecast", roomNumber: "214", ip: "10.0.0.2" }, { id: "c", name: "Lobby TV", ip: "10.0.0.3" }];
  expect(findDevices("room 21", d)).toEqual([{ room: "214", device: null }]);
  expect(findDevices("lobby", d).map((x) => x.device?.id)).toEqual(["c"]);
  expect(findDevices("10.0.0.2", d).map((x) => x.device?.id)).toEqual(["b"]);
  expect(findDevices("2", d)).toEqual([]);
});
describe("one line for many devices", () => {
  const off = (n: number, at: number, kind: "device.offline" | "device.online" = "device.offline") => ({ id: "e" + n + at, at, kind, product: "casting" as const, level: "medium" as const, title: `Room ${n} Chromecast: Went offline`, room: String(n), device: { id: "d" + n } });
  it("joins devices that stopped together, and keeps other events in place", () => {
    const rows = gather([off(1, 300_000), off(2, 290_000), { ...off(9, 280_000), kind: "threat", title: "Botnet" }, off(3, 200_000), off(4, 199_000, "device.online"), off(5, -900_000)]);
    expect(rows.map((r) => r.title)).toEqual(["3 devices went offline", "Botnet", "Room 4 Chromecast: Went offline", "Room 5 Chromecast: Went offline"]);
    expect(rows[0]).toMatchObject({ detail: "Rooms 1, 2 and 3", at: 300_000 });
    expect(rows[0].device).toBeUndefined();
  });
  it("leaves one or two alone", () => expect(gather([off(1, 5), off(2, 4)])).toHaveLength(2));
});
