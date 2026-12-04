import { describe, it, expect, beforeEach } from "vitest";
import { PmsApplier } from "../src/pms/apply.js";
import { MemoryPmsStore } from "../src/pms/store.js";
import type { PmsEventBody, PmsGuest } from "../src/pms/types.js";

const subin: PmsGuest = { title: "Mr", firstName: "Subin", lastName: "Basnet", language: "EN", vip: null };
const checkIn = (room: string, reservationId: string, guest: PmsGuest = subin): PmsEventBody => ({
  type: "checkIn", room, reservationId, guest, arrival: null, departure: "2026-12-10T11:00:00Z",
});

let store: MemoryPmsStore;
let calls: { endStay: string[]; rotate: string[] };
let applier: PmsApplier;
let failHooks = false;

beforeEach(() => {
  store = new MemoryPmsStore(["101", "102", "205"]);
  calls = { endStay: [], rotate: [] };
  failHooks = false;
  applier = new PmsApplier(
    store,
    {
      endStay: async (r) => { if (failHooks) throw new TypeError("boom Basnet"); calls.endStay.push(r); },
      rotatePairing: async (r) => { calls.rotate.push(r); },
    },
    async () => ({ nameFormat: "{TITLE} {First} {LAST}", ignoreZeros: true }),
  );
});

const room = (n: string) => store.byRoom.get(n)!;
const results = () => store.events.map((e) => e.result);
const manual = (n: string, name: string) =>
  Object.assign(room(n), { guestSource: "MANUAL", guestDisplayName: name, guestLastName: name });

describe("PmsApplier", () => {
  it("checks a guest in with the hotel's name format", async () => {
    await applier.apply(checkIn("101", "R1"));
    expect(room("101")).toMatchObject({ guestDisplayName: "MR Subin BASNET", guestSource: "PMS", reservationId: "R1", guestLastName: "Basnet" });
    expect(room("101").guestDeparture?.toISOString()).toBe("2026-12-10T11:00:00.000Z");
    expect(store.events.at(-1)).toMatchObject({ type: "checkIn", room: "101", reservationId: "R1", result: "APPLIED" });
  });

  it("matches PMS room 0101 to room 101", async () => {
    await applier.apply(checkIn("0101", "R1"));
    expect(room("101").reservationId).toBe("R1");
  });

  it("logs a room the hotel doesn't have and creates nothing", async () => {
    await applier.apply(checkIn("999", "R1"));
    expect(store.byRoom.size).toBe(3);
    expect(store.events.at(-1)).toMatchObject({ room: "999", result: "UNKNOWN_ROOM" });
  });

  it("ignores the same check-in twice", async () => {
    await applier.apply(checkIn("101", "R1"));
    const before = { ...room("101") };
    await applier.apply(checkIn("101", "R1"));
    expect(room("101")).toEqual(before);
    expect(calls.endStay).toEqual([]);
    expect(results()).toEqual(["APPLIED", "IGNORED"]);
  });

  it("a new reservation in an occupied room ends the old stay first", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply(checkIn("101", "R2", { ...subin, lastName: "Other" }));
    expect(calls.endStay).toEqual(["101"]);
    expect(room("101").reservationId).toBe("R2");
  });

  it("checks out only the matching reservation", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "checkOut", room: "101", reservationId: "R9" });
    expect(store.events.at(-1)!.result).toBe("IGNORED");
    expect(room("101").reservationId).toBe("R1");
    await applier.apply({ type: "checkOut", room: "101", reservationId: "R1" });
    expect(room("101")).toMatchObject({ reservationId: null, guestDisplayName: null, guestSource: null, guestLastName: null });
    expect(calls).toEqual({ endStay: ["101"], rotate: ["101"] });
    await applier.apply({ type: "checkOut", room: "101", reservationId: "R1" });
    expect(store.events.at(-1)!.result).toBe("IGNORED");
    expect(calls.endStay).toEqual(["101"]);
  });

  it("a surname change ends the room's Wi-Fi stay", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "guestChange", room: "101", reservationId: "R1", guest: { ...subin, lastName: "Smith" } });
    expect(room("101").guestDisplayName).toBe("MR Subin SMITH");
    expect(calls.endStay).toEqual(["101"]);
  });

  it("a first-name-only change doesn't end the stay", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "guestChange", room: "101", reservationId: "R1", guest: { ...subin, firstName: "Sub" } });
    expect(room("101").guestDisplayName).toBe("MR Sub BASNET");
    expect(calls.endStay).toEqual([]);
  });

  it("moves a guest to the new room", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "roomMove", fromRoom: "101", toRoom: "205", reservationId: "R1" });
    expect(room("205")).toMatchObject({ reservationId: "R1", guestDisplayName: "MR Subin BASNET", guestSource: "PMS" });
    expect(room("205").guestDeparture?.toISOString()).toBe("2026-12-10T11:00:00.000Z");
    expect(room("101")).toMatchObject({ reservationId: null, guestDisplayName: null });
    expect(calls).toEqual({ endStay: ["101"], rotate: ["101"] });
  });

  it("room move into an unknown room changes nothing", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "roomMove", fromRoom: "101", toRoom: "999", reservationId: "R1" });
    expect(room("101").reservationId).toBe("R1");
    expect(store.events.at(-1)).toMatchObject({ result: "UNKNOWN_ROOM", room: "999" });
    expect(calls.endStay).toEqual([]);
  });

  it("a complete resync checks out PMS guests not in it, but keeps manual guests", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply(checkIn("102", "R2"));
    manual("205", "Walk-in");
    await applier.apply({ type: "resyncStart" });
    await applier.apply(checkIn("102", "R2"));
    await applier.apply({ type: "resyncEnd", complete: true });
    expect(room("101").reservationId).toBeNull();
    expect(room("102").reservationId).toBe("R2");
    expect(room("205").guestDisplayName).toBe("Walk-in");
    expect(calls).toEqual({ endStay: ["101"], rotate: ["101"] });
    expect(store.events.at(-1)).toMatchObject({ type: "resync", result: "APPLIED", note: "complete, 1 rooms, 0 changed, 1 checked out" });
  });

  it("an incomplete resync clears nobody", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "resyncStart" });
    await applier.apply(checkIn("102", "R2"));
    await applier.apply({ type: "resyncEnd", complete: false });
    expect(room("101").reservationId).toBe("R1");
    expect(room("102").reservationId).toBe("R2");
    expect(store.events.at(-1)!.note).toBe("incomplete, 1 rooms, 1 changed, 0 checked out");
  });

  it("a duplicate complete resync changes nothing and logs only the summary", async () => {
    const resync = async () => {
      await applier.apply({ type: "resyncStart" });
      await applier.apply(checkIn("101", "R1"));
      await applier.apply({ type: "resyncEnd", complete: true });
    };
    await resync();
    const before = JSON.stringify([...store.byRoom]);
    const n = store.events.length;
    await resync();
    expect(JSON.stringify([...store.byRoom])).toBe(before);
    expect(store.events.slice(n)).toEqual([expect.objectContaining({ type: "resync", note: "complete, 1 rooms, 0 changed, 0 checked out" })]);
  });

  it("staff-entered guest survives a complete resync", async () => {
    manual("101", "Walk-in");
    await applier.apply({ type: "resyncStart" });
    await applier.apply({ type: "resyncEnd", complete: true });
    expect(room("101").guestDisplayName).toBe("Walk-in");
    expect(calls.endStay).toEqual([]);
  });

  it("a check-out during an open resync applies immediately", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "resyncStart" });
    await applier.apply({ type: "checkOut", room: "101", reservationId: "R1" });
    expect(room("101").reservationId).toBeNull();
  });

  it("a hook error is logged and the next event still applies", async () => {
    await applier.apply(checkIn("101", "R1"));
    failHooks = true;
    await expect(applier.apply({ type: "checkOut", room: "101", reservationId: "R1" })).resolves.toBeUndefined();
    expect(store.events.at(-1)).toMatchObject({ result: "ERROR", note: "failed: TypeError" });
    failHooks = false;
    await applier.apply(checkIn("102", "R2"));
    expect(room("102").reservationId).toBe("R2");
  });

  it("logs no guest names", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "guestChange", room: "101", reservationId: "R1", guest: { ...subin, lastName: "Basnet-Smith" } });
    await applier.apply({ type: "roomMove", fromRoom: "101", toRoom: "205", reservationId: "R1" });
    failHooks = true;
    await applier.apply({ type: "checkOut", room: "205", reservationId: "R1" });
    expect(store.events.length).toBeGreaterThan(3);
    for (const e of store.events) expect(JSON.stringify(e)).not.toMatch(/Basnet|Subin/i);
  });
});
