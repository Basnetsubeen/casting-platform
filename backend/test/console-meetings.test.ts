import { describe, expect, it } from "vitest";
import { across, board, joinCode, share, weekOf, type Meeting } from "../../cms/app/lib/meetings.js";

const days = weekOf(new Date(2027, 0, 14, 15)), at = (day: number, hour: number) => new Date(2027, 0, 11 + day, hour).toISOString();
const m = (id: string, from: string, to: string, areaIds: string[]) => ({ id, startsAt: from, endsAt: to, areaIds }) as Meeting;
describe("the week of events", () => {
  it("starts on Monday and places a moment by its day", () => {
    expect([days.length, days[0].getDay(), days[0].getDate()]).toEqual([8, 1, 11]);
    expect(weekOf(new Date(2027, 0, 17))[0].getDate()).toBe(11);
    expect([across(days, +days[0] - 1), across(days, +new Date(2027, 0, 12, 12)), across(days, +days[7])]).toEqual([0, 150 / 7, 100]);
  });
  it("keeps names readable by never drawing one bar over another, keeps a free meeting room, and leaves out other empty areas", () => {
    const rows = board([m("b", at(0, 10), at(0, 14), ["r1"]), m("a", at(0, 9), at(0, 12), ["r1"]), m("c", at(0, 12), at(0, 13), ["r1"]), m("d", at(-3, 9), at(9, 9), [])],
      [{ id: "r1", name: "Ballroom", kind: "MEETING" }, { id: "r2", name: "Boardroom", kind: "MEETING" }, { id: "p", name: "Pool", kind: "PUBLIC" }], days);
    expect(rows.map((r) => [r.name, r.lanes, r.bars.map((b) => b.meeting.id + b.lane)])).toEqual([["Ballroom", 3, ["a0", "b1", "c2"]], ["Boardroom", 1, []], ["Every area", 1, ["d0"]]]);
    expect(rows[2].bars[0]).toMatchObject({ left: 0, width: 100 });
    expect(board([m("n", at(6, 22), at(6, 23), [])], [], days)[0].bars[0]).toMatchObject({ left: 91, width: 9 });
  });
  it("says what each device really gets, and never guesses the line speed", () => {
    expect([share(10, 2000, 500), share(10, 400, 500), share(10, 2000, null)]).toEqual([2.5, null, null]);
  });
  it("adds a password for a room’s own Wi-Fi key", () => { expect(joinCode("Hotel", "ROOM1207KEYX")).toBe("WIFI:T:WPA;S:Hotel;P:ROOM1207KEYX;;"); });
  it("escapes a network name for a phone camera", () => { expect(joinCode('A;B "x"')).toBe('WIFI:T:nopass;S:A\\;B \\"x\\";;'); });
});
