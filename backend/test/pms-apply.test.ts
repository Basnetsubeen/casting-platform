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
    expect(store.events.at(-1)).toMatchObject({ type: "resync", result: "APPLIED", note: "complete, 1 room, 0 changed, 1 checked out" });
  });

  it("an empty complete resync clears nobody", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply(checkIn("102", "R2"));
    await applier.apply({ type: "resyncStart" });
    await applier.apply({ type: "resyncEnd", complete: true });
    expect(room("101").reservationId).toBe("R1");
    expect(room("102").reservationId).toBe("R2");
    expect(calls.endStay).toEqual([]);
    expect(store.events.at(-1)).toMatchObject({ type: "resync", result: "IGNORED", note: "empty snapshot ignored — would have checked out 2 rooms" });
  });

  it("an incomplete resync clears nobody", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "resyncStart" });
    await applier.apply(checkIn("102", "R2"));
    await applier.apply({ type: "resyncEnd", complete: false });
    expect(room("101").reservationId).toBe("R1");
    expect(room("102").reservationId).toBe("R2");
    expect(store.events.at(-1)!.note).toBe("incomplete, 1 room, 1 changed, 0 checked out");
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
    expect(store.events.slice(n)).toEqual([expect.objectContaining({ type: "resync", note: "complete, 1 room, 0 changed, 0 checked out" })]);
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

  it("a hook error is logged, keeps the guest, and the next check-in still ends the old stay", async () => {
    await applier.apply(checkIn("101", "R1"));
    failHooks = true;
    await expect(applier.apply({ type: "checkOut", room: "101", reservationId: "R1" })).resolves.toBe("ERROR");
    expect(store.events.at(-1)).toMatchObject({ result: "ERROR", note: "failed: TypeError" });
    expect(room("101").reservationId).toBe("R1");
    failHooks = false;
    await applier.apply(checkIn("101", "R2", { ...subin, lastName: "Other" }));
    expect(calls.endStay).toEqual(["101"]);
    expect(room("101").reservationId).toBe("R2");
  });

  it("a check-out during an open resync stays checked out (probe A)", async () => {
    await applier.apply({ type: "resyncStart" });
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "checkOut", room: "101", reservationId: "R1" });
    await applier.apply({ type: "resyncEnd", complete: true });
    expect(room("101").reservationId).toBeNull();
  });

  it("a room move during an open resync keeps the guest in the new room (probe B)", async () => {
    await applier.apply({ type: "resyncStart" });
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "roomMove", fromRoom: "101", toRoom: "205", reservationId: "R1" });
    await applier.apply({ type: "resyncEnd", complete: true });
    expect(room("205").reservationId).toBe("R1");
    expect(room("101").reservationId).toBeNull();
  });

  it("a room move applied twice changes nothing the second time", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "roomMove", fromRoom: "101", toRoom: "205", reservationId: "R1" });
    const before = JSON.stringify([...store.byRoom]);
    await applier.apply({ type: "roomMove", fromRoom: "101", toRoom: "205", reservationId: "R1" });
    expect(JSON.stringify([...store.byRoom])).toBe(before);
    expect(store.events.at(-1)!.result).toBe("IGNORED");
    expect(calls).toEqual({ endStay: ["101"], rotate: ["101"] });
  });

  it("a room move into an occupied room ends that room's stay first", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply(checkIn("205", "R5", { ...subin, lastName: "Other" }));
    await applier.apply({ type: "roomMove", fromRoom: "101", toRoom: "205", reservationId: "R1" });
    expect(calls.endStay).toEqual(["205", "101"]);
    expect(room("205")).toMatchObject({ reservationId: "R1", guestLastName: "Basnet" });
  });

  it("a check-in replaces a manual guest and ends their stay", async () => {
    manual("101", "Walk-in");
    await applier.apply(checkIn("101", "R1"));
    expect(calls.endStay).toEqual(["101"]);
    expect(room("101")).toMatchObject({ guestSource: "PMS", reservationId: "R1" });
  });

  it("a resyncStart while one is open abandons the old one without clearing", async () => {
    await applier.apply({ type: "resyncStart" });
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "resyncStart" });
    expect(store.events.at(-1)).toMatchObject({ type: "resync", note: "incomplete, 1 room, 1 changed, 0 checked out" });
    expect(room("101").reservationId).toBe("R1");
    await applier.apply(checkIn("102", "R2"));
    await applier.apply({ type: "resyncEnd", complete: true });
    expect(room("101").reservationId).toBeNull();
    expect(room("102").reservationId).toBe("R2");
    expect(store.events.at(-1)!.note).toBe("complete, 1 room, 1 changed, 1 checked out");
  });

  it("a stray resyncEnd does nothing", async () => {
    await applier.apply(checkIn("101", "R1"));
    const n = store.events.length;
    await applier.apply({ type: "resyncEnd", complete: true });
    expect(room("101").reservationId).toBe("R1");
    expect(store.events.length).toBe(n);
  });

  it("a room sent as 0101 survives a complete resync", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "resyncStart" });
    await applier.apply(checkIn("0101", "R1"));
    await applier.apply({ type: "resyncEnd", complete: true });
    expect(room("101").reservationId).toBe("R1");
    expect(calls.endStay).toEqual([]);
  });

  it("a non-object event doesn't stop later events", async () => {
    for (const bad of [null, "x", 5]) await expect(applier.apply(bad as unknown as PmsEventBody)).resolves.toBeUndefined();
    await applier.apply(checkIn("101", "R1"));
    expect(room("101").reservationId).toBe("R1");
    expect(results()).toEqual(["IGNORED", "IGNORED", "IGNORED", "APPLIED"]);
  });

  it("a stale snapshot check-in after a live check-out doesn't bring the guest back", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "resyncStart" });
    await applier.apply({ type: "checkOut", room: "101", reservationId: "R1" });
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "resyncEnd", complete: true });
    expect(room("101").reservationId).toBeNull();
    expect(store.events.at(-1)!.note).toBe("complete, 1 room, 0 changed, 0 checked out");
  });

  it("a stale snapshot check-in after a live room move doesn't duplicate the guest", async () => {
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "resyncStart" });
    await applier.apply({ type: "roomMove", fromRoom: "101", toRoom: "205", reservationId: "R1" });
    await applier.apply(checkIn("101", "R1"));
    await applier.apply({ type: "resyncEnd", complete: true });
    expect(room("101").reservationId).toBeNull();
    expect(room("205").reservationId).toBe("R1");
  });

  it("logs an unknown event type as ignored", async () => {
    await applier.apply({ type: "bogus" } as unknown as PmsEventBody);
    expect(store.events.at(-1)).toMatchObject({ result: "IGNORED", note: "unknown event type" });
  });

  it("concurrent apply() calls run in order", async () => {
    const slow = new PmsApplier(
      store,
      {
        endStay: async (r) => { await new Promise((ok) => setTimeout(ok, 5)); calls.endStay.push(r); },
        rotatePairing: async (r) => { calls.rotate.push(r); },
      },
      async () => ({ nameFormat: "{TITLE} {First} {LAST}", ignoreZeros: true }),
    );
    await Promise.all([
      slow.apply(checkIn("101", "R1")),
      slow.apply(checkIn("101", "R2", { ...subin, lastName: "Other" })),
      slow.apply({ type: "checkOut", room: "101", reservationId: "R2" }),
    ]);
    expect(results()).toEqual(["APPLIED", "APPLIED", "APPLIED"]);
    expect(room("101").reservationId).toBeNull();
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
