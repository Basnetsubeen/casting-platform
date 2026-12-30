import { describe, expect, it } from "vitest";
import { checkOutState, leavesToday } from "../src/guest-services/bill.js";
import { occupied } from "../src/guest-services/occupied.js";
import { dueNow } from "../src/guest-services/stay-messages.js";
import { PmsApplier } from "../src/pms/apply.js";
import { MemoryPmsStore } from "../src/pms/store.js";

const at = (s: string) => new Date(s);
const guest = { title: null, firstName: "Ada", lastName: "Lovelace", language: null, vip: null };

describe("a departure date without a time", () => {
  it("lasts through that day at the hotel, wherever it is, and moves when the stay is extended", async () => {
    const zone = process.env.TZ;
    try {
      for (const TZ of ["Pacific/Honolulu", "UTC", "Pacific/Auckland"]) {
        process.env.TZ = TZ;
        const store = new MemoryPmsStore(["101"]), pms = new PmsApplier(store, { endStay: async () => {}, rotatePairing: async () => {} }, async () => ({ nameFormat: "{First}", ignoreZeros: true }));
        const leaves = () => store.byRoom.get("101")!.guestDeparture!;
        await pms.apply({ type: "checkIn", room: "101", reservationId: "R1", guest, arrival: null, departure: "2026-12-10" });
        expect([leaves() > at("2026-12-10T23:00:00"), leaves() < at("2026-12-11T00:00:00")]).toEqual([true, true]);
        await pms.apply({ type: "guestChange", room: "101", reservationId: "R1", guest });
        expect(leaves().getDate()).toBe(10);
        await pms.apply({ type: "guestChange", room: "101", reservationId: "R1", guest, departure: "2026-12-12" });
        expect(leaves().getDate()).toBe(12);
      }
    } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
    const tonight = new Date(); tonight.setHours(23, 59, 59);
    expect(occupied({ isActive: true, guestDisplayName: "Ada", reservationId: null, guestDeparture: tonight })).toBe(true);
  });
});

it("a check-out is in doubt or late when it takes too long", () => {
  const c = (state: string, seconds: number, stayId = "s") => checkOutState({ state, stayId, askedAt: at("2026-12-30T10:00:00") }, "s", new Date(at("2026-12-30T10:00:00").getTime() + seconds * 1000));
  expect([c("ASKED", 10), c("ASKED", 100), c("ACCEPTED", 120), c("ACCEPTED", 200), c("REFUSED", 5), c("ACCEPTED", 9999, "old")]).toEqual(["asked", "unsure", "started", "late", "refused", "done"]);
  const now = at("2026-12-30T08:00:00");
  expect([leavesToday({ guestDeparture: at("2026-12-30T23:59:59") }, now), leavesToday({ guestDeparture: at("2026-12-31T11:00:00") }, now), leavesToday({ guestDeparture: null }, now)]).toEqual([true, false, true]);
});

it("automatic messages follow the hotel's clock and the guest's last day", () => {
  const due = (moment: string, leaves: string | null, now: string) => dueNow({ moment, atMinute: 20 * 60 }, { guestDeparture: leaves ? at(leaves) : null }, at(now));
  expect(["19:59", "20:00", "21:59", "22:00"].map((t) => due("EVENING", null, `2026-12-30T${t}:00`))).toEqual([false, true, true, false]);
  expect([due("EVENING", "2026-12-30T23:59:59", "2026-12-30T20:00:00"), due("LEAVING_DAY", "2026-12-30T23:59:59", "2026-12-30T20:00:00"), due("BEFORE_LEAVING", "2026-12-31T11:00:00", "2026-12-30T20:00:00")]).toEqual([false, true, true]);
  expect([due("LEAVING_DAY", null, "2026-12-30T20:00:00"), due("BEFORE_LEAVING", "2027-01-01T11:00:00", "2026-12-30T20:00:00")]).toEqual([false, false]);
});
