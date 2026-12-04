import { formatName, roomKey } from "./format.js";
import type { PmsLogEntry, PmsStore, RoomGuestRow } from "./store.js";
import type { PmsEventBody, PmsGuest } from "./types.js";

export type PmsHooks = { endStay(room: string): Promise<void>; rotatePairing(room: string): Promise<void> };
export type PmsSettings = { nameFormat: string; ignoreZeros: boolean };
type CheckIn = Extract<PmsEventBody, { type: "checkIn" }>;
type Outcome = Omit<PmsLogEntry, "type" | "reservationId">;

const hasGuest = (r: RoomGuestRow) =>
  r.guestSource != null || r.guestDisplayName != null || r.guestLastName != null || r.reservationId != null;
const sameName = (a: string | null, b: string | null) => {
  const n = (s: string | null) => (s ?? "").normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
  return n(a) === n(b);
};
const toDate = (s: string | null) => {
  const d = s ? new Date(s) : null;
  return d && !isNaN(d.getTime()) ? d : null;
};
const errorName = (err: unknown) => (err instanceof Error ? err.constructor.name : typeof err);

/**
 * Applies PMS events to rooms. Notes never contain guest names. apply() never throws and
 * runs one event at a time (the webhook and the sync loop may call it concurrently).
 */
export class PmsApplier {
  private chain: Promise<void> = Promise.resolve();
  private snapshot: CheckIn[] | null = null;

  constructor(
    private store: PmsStore,
    private hooks: PmsHooks,
    private settings: () => Promise<PmsSettings>,
  ) {}

  apply(e: PmsEventBody): Promise<void> {
    const run = this.chain.then(() => this.run(e));
    this.chain = run;
    return run;
  }

  private async run(e: PmsEventBody) {
    try {
      await this.handle(e, await this.settings());
    } catch (err) {
      await this.fail(e, err);
    }
  }

  private async handle(e: PmsEventBody, s: PmsSettings) {
    switch (e.type) {
      case "resyncStart":
        if (this.snapshot) await this.endResync(false, s);
        this.snapshot = [];
        return;
      case "resyncEnd":
        if (this.snapshot) await this.endResync(e.complete, s);
        return;
      case "checkIn":
        if (this.snapshot) this.snapshot.push(e);
        else await this.log(e, await this.checkIn(e, s));
        return;
      case "checkOut":
        return this.log(e, await this.checkOut(e, s));
      case "guestChange":
        return this.log(e, await this.guestChange(e, s));
      case "roomMove":
        return this.log(e, await this.roomMove(e, s));
    }
  }

  private async find(room: string, s: PmsSettings) {
    const key = roomKey(room, s.ignoreZeros);
    return (await this.store.rooms()).find((r) => roomKey(r.roomNumber, s.ignoreZeros) === key);
  }

  private async setGuest(room: string, guest: PmsGuest, reservationId: string, departure: Date | null, s: PmsSettings) {
    await this.store.setGuest(room, { guest, reservationId, departure, displayName: formatName(s.nameFormat, guest) });
  }

  private async checkOutRoom(room: string) {
    await this.store.clearGuest(room);
    await this.hooks.endStay(room);
    await this.hooks.rotatePairing(room);
  }

  /** Same reservation already in the room: write only what changed; a new surname ends the Wi-Fi stay. */
  private async update(r: RoomGuestRow, guest: PmsGuest, departure: Date | null, s: PmsSettings): Promise<Outcome> {
    const room = r.roomNumber;
    const unchanged =
      r.guestSource === "PMS" &&
      r.guestTitle === guest.title &&
      r.guestFirstName === guest.firstName &&
      r.guestLastName === guest.lastName &&
      r.guestLanguage === guest.language &&
      r.guestVip === guest.vip &&
      r.guestDisplayName === formatName(s.nameFormat, guest) &&
      (r.guestDeparture?.getTime() ?? null) === (departure?.getTime() ?? null);
    if (unchanged) return { room, result: "IGNORED", note: "no change" };
    const newSurname = !sameName(r.guestLastName, guest.lastName);
    if (newSurname) await this.hooks.endStay(room);
    await this.setGuest(room, guest, r.reservationId!, departure, s);
    return { room, result: "APPLIED", note: newSurname ? "surname changed" : "updated" };
  }

  private async checkIn(e: CheckIn, s: PmsSettings): Promise<Outcome> {
    const r = await this.find(e.room, s);
    if (!r) return { room: e.room, result: "UNKNOWN_ROOM" };
    const departure = toDate(e.departure);
    if (r.reservationId === e.reservationId) return this.update(r, e.guest, departure, s);
    const replaced = hasGuest(r);
    if (replaced) await this.hooks.endStay(r.roomNumber);
    await this.setGuest(r.roomNumber, e.guest, e.reservationId, departure, s);
    return { room: r.roomNumber, result: "APPLIED", note: replaced ? "replaced previous guest" : undefined };
  }

  private async guestChange(e: Extract<PmsEventBody, { type: "guestChange" }>, s: PmsSettings): Promise<Outcome> {
    const r = await this.find(e.room, s);
    if (!r) return { room: e.room, result: "UNKNOWN_ROOM" };
    if (r.reservationId === e.reservationId) return this.update(r, e.guest, r.guestDeparture, s);
    if (hasGuest(r)) return { room: r.roomNumber, result: "IGNORED", note: "reservation not in room" };
    await this.setGuest(r.roomNumber, e.guest, e.reservationId, null, s);
    return { room: r.roomNumber, result: "APPLIED", note: "checked in" };
  }

  private async checkOut(e: Extract<PmsEventBody, { type: "checkOut" }>, s: PmsSettings): Promise<Outcome> {
    const r = await this.find(e.room, s);
    if (!r) return { room: e.room, result: "UNKNOWN_ROOM" };
    if (!hasGuest(r)) return { room: r.roomNumber, result: "IGNORED", note: "room empty" };
    if (r.reservationId !== e.reservationId && r.reservationId != null)
      return { room: r.roomNumber, result: "IGNORED", note: "reservation not in room" };
    await this.checkOutRoom(r.roomNumber);
    return { room: r.roomNumber, result: "APPLIED" };
  }

  private async roomMove(e: Extract<PmsEventBody, { type: "roomMove" }>, s: PmsSettings): Promise<Outcome> {
    const from = await this.find(e.fromRoom, s);
    if (!from) return { room: e.fromRoom, result: "UNKNOWN_ROOM" };
    if (from.reservationId !== e.reservationId) return { room: from.roomNumber, result: "IGNORED", note: "reservation not in room" };
    const to = await this.find(e.toRoom, s);
    if (!to) return { room: e.toRoom, result: "UNKNOWN_ROOM" };
    if (to.roomNumber === from.roomNumber) return { room: from.roomNumber, result: "IGNORED", note: "same room" };
    if (hasGuest(to)) await this.hooks.endStay(to.roomNumber);
    const guest: PmsGuest = {
      title: from.guestTitle,
      firstName: from.guestFirstName,
      lastName: from.guestLastName ?? "",
      language: from.guestLanguage,
      vip: from.guestVip,
    };
    await this.setGuest(to.roomNumber, guest, e.reservationId, from.guestDeparture, s);
    await this.checkOutRoom(from.roomNumber);
    return { room: from.roomNumber, result: "APPLIED", note: `moved to ${to.roomNumber}` };
  }

  /** Unchanged snapshot entries aren't logged one by one: OHIP sends a full snapshot every 2 minutes. */
  private async endResync(complete: boolean, s: PmsSettings) {
    const buffered = this.snapshot ?? [];
    this.snapshot = null;
    let changed = 0;
    let out = 0;
    for (const c of buffered) {
      try {
        const o = await this.checkIn(c, s);
        if (o.result === "APPLIED") changed++;
        if (o.result !== "IGNORED") await this.log(c, o);
      } catch (err) {
        await this.fail(c, err);
      }
    }
    if (complete) {
      const keys = new Set(buffered.map((c) => roomKey(c.room, s.ignoreZeros)));
      // Only PMS guests: staff-entered (MANUAL) guests are never cleared by a resync.
      for (const r of await this.store.rooms()) {
        if (r.guestSource !== "PMS" || keys.has(roomKey(r.roomNumber, s.ignoreZeros))) continue;
        const entry = { type: "checkOut", room: r.roomNumber, reservationId: r.reservationId };
        try {
          await this.checkOutRoom(r.roomNumber);
          out++;
          await this.safeLog({ ...entry, result: "APPLIED", note: "not in resync" });
        } catch (err) {
          await this.safeLog({ ...entry, result: "ERROR", note: `failed: ${errorName(err)}` });
        }
      }
    }
    const note = `${complete ? "complete" : "incomplete"}, ${buffered.length} rooms, ${changed} changed, ${out} checked out`;
    await this.safeLog({ type: "resync", room: null, reservationId: null, result: "APPLIED", note });
  }

  private log(e: PmsEventBody, o: Outcome) {
    return this.safeLog({ type: e.type, reservationId: "reservationId" in e ? e.reservationId : null, ...o });
  }

  private fail(e: PmsEventBody, err: unknown) {
    const room = "room" in e ? e.room : "fromRoom" in e ? e.fromRoom : null;
    // Constructor name only: error messages may carry guest data.
    return this.log(e, { room, result: "ERROR", note: `failed: ${errorName(err)}` });
  }

  private async safeLog(entry: PmsLogEntry) {
    try {
      await this.store.log(entry);
    } catch {
      // The event log is best effort; never let it stop event processing.
    }
  }
}
