import { formatName, roomKey } from "./format.js";
import type { PmsLogEntry, PmsStore, RoomGuestRow } from "./store.js";
import type { PmsEventBody, PmsGuest } from "./types.js";

export type PmsHooks = { endStay(room: string): Promise<void>; rotatePairing(room: string): Promise<void> };
export type PmsSettings = { nameFormat: string; ignoreZeros: boolean };
type CheckIn = Extract<PmsEventBody, { type: "checkIn" }>;
/** Open resync: rooms a complete resync must not clear, plus counts for the summary row. */
/** `gone`: reservations checked out or moved during the resync; a later (stale) snapshot check-in for them is skipped. */
type Resync = { keep: Set<string>; gone: Set<string>; rooms: number; changed: number };
type Outcome = Omit<PmsLogEntry, "type" | "reservationId">;

const hasGuest = (r: RoomGuestRow) =>
  r.guestSource != null || r.guestDisplayName != null || r.guestLastName != null || r.reservationId != null;
const sameName = (a: string | null, b: string | null) => {
  const n = (s: string | null) => (s ?? "").normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
  return n(a) === n(b);
};
const toDate = (s: string | null) => {
  // A date without a time is the guest's last day: the stay lasts until they leave or that day ends here, not until midnight UTC.
  const day = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s ?? "");
  if (day) return new Date(+day[1], +day[2] - 1, +day[3], 23, 59, 59);
  const d = s ? new Date(s) : null;
  return d && !isNaN(d.getTime()) ? d : null;
};
const isObject = (e: unknown): e is object => typeof e === "object" && e !== null;
const errorName = (err: unknown) => (err instanceof Error ? err.constructor.name : typeof err);

/**
 * Applies PMS events to rooms. Notes never contain guest names. apply() never throws and
 * runs one event at a time (the webhook and the sync loop may call it concurrently).
 */
export class PmsApplier {
  private chain: Promise<void> = Promise.resolve();
  private resync: Resync | null = null;

  constructor(
    private store: PmsStore,
    private hooks: PmsHooks,
    private settings: () => Promise<PmsSettings>,
  ) {}

  /** Resolves to the logged result of a room event (undefined for resync markers). */
  apply(e: PmsEventBody): Promise<PmsLogEntry["result"] | void> {
    const run = this.chain.then(() => this.run(e));
    this.chain = run.then(() => {}, () => {}); // a rejected chain would drop every later event
    return run;
  }

  private async run(e: PmsEventBody) {
    try {
      return await this.handle(e, await this.settings());
    } catch (err) {
      return this.fail(e, err);
    }
  }

  private async handle(e: PmsEventBody, s: PmsSettings) {
    if (!isObject(e)) return this.unknown();
    const rs = this.resync;
    const keep = (room: string) => rs?.keep.add(roomKey(room, s.ignoreZeros));
    switch (e.type) {
      case "resyncStart":
        if (rs) await this.summary(rs, false, 0); // abandoned: nothing cleared
        this.resync = { keep: new Set(), gone: new Set(), rooms: 0, changed: 0 };
        return;
      case "resyncEnd":
        if (rs) await this.endResync(rs, e.complete, s);
        return;
      case "checkIn": {
        keep(e.room);
        if (rs) rs.rooms++;
        if (rs?.gone.has(e.reservationId)) return;
        const o = await this.checkIn(e, s);
        if (rs && o.result === "APPLIED") rs.changed++;
        // Unchanged snapshot entries aren't logged one by one: OHIP sends a full snapshot every 2 minutes.
        if (!rs || o.result !== "IGNORED") await this.log(e, o);
        return;
      }
      case "checkOut":
        rs?.gone.add(e.reservationId);
        return this.log(e, await this.checkOut(e, s));
      case "guestChange":
        keep(e.room);
        return this.log(e, await this.guestChange(e, s));
      case "roomMove":
        keep(e.toRoom);
        rs?.gone.add(e.reservationId);
        return this.log(e, await this.roomMove(e, s));
      default:
        return this.unknown();
    }
  }

  private async find(room: string, s: PmsSettings) {
    const key = roomKey(room, s.ignoreZeros);
    return (await this.store.rooms()).find((r) => roomKey(r.roomNumber, s.ignoreZeros) === key);
  }

  private async setGuest(room: string, guest: PmsGuest, reservationId: string, departure: Date | null, s: PmsSettings) {
    await this.store.setGuest(room, { guest, reservationId, departure, displayName: formatName(s.nameFormat, guest) });
  }

  /** Hooks first: if one fails the guest stays, so the next check-in still ends the old Wi-Fi stay. */
  private async checkOutRoom(room: string) {
    await this.hooks.endStay(room);
    await this.hooks.rotatePairing(room);
    await this.store.clearGuest(room);
  }

  /** Same reservation already in the room: write only what changed; a new surname ends the Wi-Fi stay. */
  private async update(r: RoomGuestRow, guest: PmsGuest, departure: Date | null, s: PmsSettings): Promise<Outcome> {
    const room = r.roomNumber;
    const unchanged =
      r.guestSource === "PMS" &&
      (r.guestTitle ?? null) === (guest.title ?? null) &&
      (r.guestFirstName ?? null) === (guest.firstName ?? null) &&
      (r.guestLastName ?? null) === (guest.lastName ?? null) &&
      (r.guestLanguage ?? null) === (guest.language ?? null) &&
      (r.guestVip ?? null) === (guest.vip ?? null) &&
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
    if (r.reservationId === e.reservationId) return this.update(r, e.guest, e.departure === undefined ? r.guestDeparture : toDate(e.departure), s);
    if (hasGuest(r)) return { room: r.roomNumber, result: "IGNORED", note: "reservation not in room" };
    await this.setGuest(r.roomNumber, e.guest, e.reservationId, toDate(e.departure ?? null), s);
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

  private async endResync(rs: Resync, complete: boolean, s: PmsSettings) {
    this.resync = null;
    let out = 0;
    if (complete) {
      // Only PMS guests: staff-entered (MANUAL) guests are never cleared by a resync.
      const gone = (await this.store.rooms()).filter((r) => r.guestSource === "PMS" && !rs.keep.has(roomKey(r.roomNumber, s.ignoreZeros)));
      // An empty snapshot is far likelier a PMS fault than a hotel with no guests: never check everyone out on it.
      if (rs.keep.size === 0 && gone.length) {
        const note = `empty snapshot ignored — would have checked out ${gone.length} room${gone.length === 1 ? "" : "s"}`;
        return this.safeLog({ type: "resync", room: null, reservationId: null, result: "IGNORED", note });
      }
      for (const r of gone) {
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
    await this.summary(rs, complete, out);
  }

  private summary(rs: Resync, complete: boolean, out: number) {
    const rooms = `${rs.rooms} room${rs.rooms === 1 ? "" : "s"}`;
    const note = `${complete ? "complete" : "incomplete"}, ${rooms}, ${rs.changed} changed, ${out} checked out`;
    return this.safeLog({ type: "resync", room: null, reservationId: null, result: "APPLIED", note });
  }

  private unknown() {
    return this.safeLog({ type: "unknown", room: null, reservationId: null, result: "IGNORED", note: "unknown event type" });
  }

  private async log(e: PmsEventBody, o: Outcome) {
    await this.safeLog({ type: e.type, reservationId: "reservationId" in e ? e.reservationId : null, ...o });
    return o.result;
  }

  private fail(e: PmsEventBody, err: unknown) {
    if (!isObject(e)) return this.unknown();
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
