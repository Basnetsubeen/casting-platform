import type { PrismaClient } from "@prisma/client";
import { DEFAULT_PMS_SETTINGS, type PmsSettingsRecord } from "./settings.js";
import type { PmsGuest } from "./types.js";

export type RoomGuestRow = {
  roomNumber: string;
  reservationId: string | null;
  guestSource: "PMS" | "MANUAL" | null;
  guestLastName: string | null;
  guestDisplayName: string | null;
  guestTitle: string | null;
  guestFirstName: string | null;
  guestLanguage: string | null;
  guestVip: string | null;
  guestDeparture: Date | null;
};
export type SetGuest = { guest: PmsGuest; reservationId: string; departure: Date | null; displayName: string };
export type PmsLogEntry = {
  type: string;
  room: string | null;
  reservationId: string | null;
  result: "APPLIED" | "IGNORED" | "UNKNOWN_ROOM" | "ERROR";
  note?: string;
};
export type PmsEventRow = Required<Omit<PmsLogEntry, "note">> & { id: string; at: Date; note: string | null };

export interface PmsStore {
  rooms(): Promise<RoomGuestRow[]>;
  /** Sets guestSource = "PMS". */
  setGuest(roomNumber: string, g: SetGuest): Promise<void>;
  clearGuest(roomNumber: string): Promise<void>;
  log(e: PmsLogEntry): Promise<void>;
  lastSeq(): Promise<number>;
  saveSeq(seq: number): Promise<void>;
  /** SiteConfig "pms", with defaults for anything unset. */
  settings(): Promise<PmsSettingsRecord>;
  saveSettings(s: PmsSettingsRecord): Promise<void>;
  /** Newest first. `roomSuffix` narrows to rows whose room ends with it (callers match exactly). */
  recentEvents(take: number, roomSuffix?: string): Promise<PmsEventRow[]>;
  purgeEvents(before: Date): Promise<void>;
}

const guestFields = (g: SetGuest) => ({
  reservationId: g.reservationId,
  guestSource: "PMS" as const,
  guestLastName: g.guest.lastName,
  guestDisplayName: g.displayName,
  guestTitle: g.guest.title,
  guestFirstName: g.guest.firstName,
  guestLanguage: g.guest.language,
  guestVip: g.guest.vip,
  guestDeparture: g.departure,
});
const noGuest = {
  reservationId: null,
  guestSource: null,
  guestLastName: null,
  guestDisplayName: null,
  guestTitle: null,
  guestFirstName: null,
  guestLanguage: null,
  guestVip: null,
  guestDeparture: null,
};

export class MemoryPmsStore implements PmsStore {
  // Not named `rooms`: that's the interface method.
  byRoom = new Map<string, RoomGuestRow>();
  events: PmsEventRow[] = [];
  seq = 0;
  saved: PmsSettingsRecord = { ...DEFAULT_PMS_SETTINGS };
  constructor(roomNumbers: string[] = []) {
    for (const n of roomNumbers) this.byRoom.set(n, { roomNumber: n, ...noGuest });
  }
  async rooms() {
    return [...this.byRoom.values()].map((r) => ({ ...r }));
  }
  async setGuest(roomNumber: string, g: SetGuest) {
    this.byRoom.set(roomNumber, { roomNumber, ...guestFields(g) });
  }
  async clearGuest(roomNumber: string) {
    this.byRoom.set(roomNumber, { roomNumber, ...noGuest });
  }
  async log(e: PmsLogEntry) {
    this.events.push({ ...e, note: e.note ?? null, id: String(this.events.length + 1), at: new Date() });
  }
  async lastSeq() {
    return this.seq;
  }
  async saveSeq(seq: number) {
    this.seq = seq;
  }
  async settings() {
    return { ...this.saved };
  }
  async saveSettings(s: PmsSettingsRecord) {
    this.saved = { ...s };
  }
  async recentEvents(take: number, roomSuffix?: string) {
    return this.events
      .filter((e) => !roomSuffix || e.room?.endsWith(roomSuffix))
      .reverse()
      .slice(0, take)
      .map((e) => ({ ...e }));
  }
  async purgeEvents(before: Date) {
    this.events = this.events.filter((e) => e.at >= before);
  }
}

const SEQ_ID = "pms-sync";
const SETTINGS_ID = "pms";

export class PrismaPmsStore implements PmsStore {
  constructor(private db: PrismaClient) {}
  async rooms(): Promise<RoomGuestRow[]> {
    const rows = await this.db.room.findMany({
      select: {
        roomNumber: true, reservationId: true, guestSource: true, guestLastName: true, guestDisplayName: true,
        guestTitle: true, guestFirstName: true, guestLanguage: true, guestVip: true, guestDeparture: true,
      },
    });
    return rows.map((r) => ({ ...r, guestSource: r.guestSource === "PMS" || r.guestSource === "MANUAL" ? (r.guestSource as "PMS" | "MANUAL") : null }));
  }
  async setGuest(roomNumber: string, g: SetGuest) {
    await this.db.room.update({ where: { roomNumber }, data: guestFields(g) });
  }
  async clearGuest(roomNumber: string) {
    await this.db.room.update({ where: { roomNumber }, data: noGuest });
  }
  async log(e: PmsLogEntry) {
    await this.db.pmsEvent.create({ data: { type: e.type, room: e.room, reservationId: e.reservationId, result: e.result, note: e.note ?? null } });
  }
  async lastSeq() {
    const row = await this.db.siteConfig.findUnique({ where: { id: SEQ_ID } });
    const n = Number((row?.payload as { lastSeq?: unknown } | null)?.lastSeq);
    return Number.isFinite(n) ? n : 0;
  }
  async saveSeq(seq: number) {
    const payload = { lastSeq: seq };
    await this.db.siteConfig.upsert({ where: { id: SEQ_ID }, create: { id: SEQ_ID, payload }, update: { payload } });
  }
  async settings(): Promise<PmsSettingsRecord> {
    const row = await this.db.siteConfig.findUnique({ where: { id: SETTINGS_ID } });
    return { ...DEFAULT_PMS_SETTINGS, ...(row?.payload as Partial<PmsSettingsRecord> | null) };
  }
  async saveSettings(s: PmsSettingsRecord) {
    const payload = s as object;
    await this.db.siteConfig.upsert({ where: { id: SETTINGS_ID }, create: { id: SETTINGS_ID, payload }, update: { payload } });
  }
  async recentEvents(take: number, roomSuffix?: string) {
    const rows = await this.db.pmsEvent.findMany({
      where: roomSuffix ? { room: { endsWith: roomSuffix } } : {},
      orderBy: { at: "desc" },
      take,
    });
    return rows.map((r) => ({ ...r, result: r.result as PmsLogEntry["result"] }));
  }
  async purgeEvents(before: Date) {
    await this.db.pmsEvent.deleteMany({ where: { at: { lt: before } } });
  }
}
