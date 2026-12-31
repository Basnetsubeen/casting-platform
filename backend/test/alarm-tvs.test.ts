import { expect, it } from "vitest";
import { alarmTvs } from "../src/guest-services/alarm-tvs.js";

const T = Date.parse("2026-12-31T20:00:00Z"), S = 1000;
const call = (roomNumber: string, at: number, more = {}) => ({ roomId: "id" + roomNumber, at: new Date(at), snoozedUntil: null, answeredAt: null, room: { roomNumber, isActive: true, guestDisplayName: null, reservationId: "R1", guestDeparture: null, ...more } });
function setup(rows: ReturnType<typeof call>[], works = true) {
  const woken: string[] = [], said: string[] = []; let now = T;
  const tick = alarmTvs({ wakeUpCall: { findMany: async () => rows } } as never, async (room) => { woken.push(room); if (!works) throw new Error("The TV did not answer."); }, (m) => said.push(m), () => now);
  return { woken, said, at: async (t: number) => { now = t; await tick(); } };
}
it("switches the TV on half a minute before the alarm, once", async () => {
  const s = setup([call("204", T)]);
  await s.at(T - 60 * S); expect(s.woken).toEqual([]);
  await s.at(T - 25 * S); await s.at(T - 15 * S); await s.at(T + 5 * S); expect(s.woken).toEqual(["204"]);
});
it("tries a TV that doesn't answer three times, and then says so once", async () => {
  const s = setup([call("204", T)], false);
  for (let i = -2; i < 6; i++) await s.at(T + i * 10 * S);
  expect(s.woken).toHaveLength(3); expect(s.said).toEqual(["The alarm of room 204 could not switch the TV on: The TV did not answer."]);
});
it("leaves answered, missed, empty and switched-off rooms alone", async () => {
  const s = setup([{ ...call("1", T), answeredAt: new Date(T) as never }, call("2", T - 6 * 60 * S), call("3", T, { reservationId: null }), call("4", T, { isActive: false })]);
  await s.at(T); expect(s.woken).toEqual([]);
});
it("rings again after a snooze, on a TV the guest switched off meanwhile", async () => {
  const row = call("204", T), s = setup([row]); await s.at(T);
  row.snoozedUntil = new Date(T + 600 * S) as never; await s.at(T + 60 * S); expect(s.woken).toHaveLength(1);
  await s.at(T + 590 * S); expect(s.woken).toHaveLength(2);
});
