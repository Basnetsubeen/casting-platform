// Copied from pms-service/src/types.ts: the two packages don't share code.
export type PmsGuest = { title: string | null; firstName: string | null; lastName: string; language: string | null; vip: string | null };
export type PmsEventBody =
  | { type: "checkIn"; room: string; reservationId: string; guest: PmsGuest; arrival: string | null; departure: string | null }
  | { type: "checkOut"; room: string; reservationId: string }
  | { type: "guestChange"; room: string; reservationId: string; guest: PmsGuest; departure?: string | null }
  | { type: "roomMove"; fromRoom: string; toRoom: string; reservationId: string }
  | { type: "resyncStart" }
  | { type: "resyncEnd"; complete: boolean };
