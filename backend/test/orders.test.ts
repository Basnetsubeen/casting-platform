import { afterEach, describe, expect, it } from "vitest";
import { isOpen } from "../src/guest-services/orders.js";
import { messageFor } from "../src/guest-services/messages.js";
import { showAt } from "../src/screens.js";

const at = (text: string) => new Date(text);
const zone = process.env.TZ;
afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

describe("kitchen hours", () => {
  it("follow the hotel's clock and may run past midnight", () => {
    const night = { opensAt: 18 * 60, closesAt: 2 * 60 };
    expect(["17:59", "18:00", "23:59"].map((t) => isOpen(night, at(`2026-12-24T${t}:00`)))).toEqual([false, true, true]);
    expect(["01:59", "02:00"].map((t) => isOpen(night, at(`2026-12-24T${t}:00`)))).toEqual([true, false]);
    expect(isOpen({ opensAt: null, closesAt: null }, new Date())).toBe(true);
    expect(["06:59", "07:00", "11:00"].map((t) => isOpen({ opensAt: 420, closesAt: 660 }, at(`2026-12-24T${t}:00`)))).toEqual([false, true, false]);
  });
  it("move with the hotel's time zone", () => {
    const moment = at("2026-12-24T20:30:00Z"), breakfast = { opensAt: 7 * 60, closesAt: 11 * 60 };
    process.env.TZ = "UTC";
    expect(isOpen(breakfast, moment)).toBe(false);
    process.env.TZ = "Australia/Sydney";
    expect(isOpen(breakfast, moment)).toBe(true);
  });
});

describe("lobby screens", () => {
  // 24 December 2026 is a Thursday (4).
  const s = { showId: "day", schedule: [{ days: [4], from: 22 * 60, to: 60, showId: "bar" }, { days: [1, 2, 3, 4, 5], from: 420, to: 600, showId: "breakfast" }] };
  it("play the first show that covers this moment, and the usual one otherwise", () => {
    expect(["2026-12-24T07:00", "2026-12-24T10:00", "2026-12-26T08:00"].map((t) => showAt(s, at(t + ":00")))).toEqual(["breakfast", "day", "day"]);
  });
  it("keep a late show going past midnight, but only after the day it started", () => {
    expect(["2026-12-24T00:30", "2026-12-24T22:00", "2026-12-25T00:59", "2026-12-25T01:00", "2026-12-25T22:30"].map((t) => showAt(s, at(t + ":00")))).toEqual(["day", "bar", "bar", "day", "day"]);
  });
});

it("fills in the guest and room, without reading the name as a pattern", () => {
  const m = { title: "Hello {guest}", body: "Room {room}: your car is here, {Guest}." };
  expect(messageFor({ id: "r", roomNumber: "101", guestDisplayName: "$& {room}" }, m, "desk").title).toBe("Hello $& 101");
  expect(messageFor({ id: "r", roomNumber: "101", guestDisplayName: " " }, m, "desk")).toMatchObject({ title: "Hello guest", body: "Room 101: your car is here, guest." });
});
it("speaks the language of the booking, and the hotel's own where there are no words for it", () => {
  const m = { title: "Your car", body: "It waits, {guest}.", words: { de: { title: "Ihr Auto", body: "Es wartet, {guest}." } } };
  const to = (guestLanguage: string | null) => messageFor({ id: "r", roomNumber: "101", guestDisplayName: "Ada", guestLanguage }, m, "desk");
  // GE is how property systems that speak FIAS write German.
  for (const code of ["de", "de-AT", "GE"]) expect(to(code)).toMatchObject({ title: "Ihr Auto", body: "Es wartet, Ada." });
  for (const code of ["fr", "", null, "constructor", "__proto__"]) expect(to(code).title).toBe("Your car");
  expect(to("de")).not.toHaveProperty("words");
});
