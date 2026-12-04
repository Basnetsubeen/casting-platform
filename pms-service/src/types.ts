export type PmsGuest = { title: string | null; firstName: string | null; lastName: string; language: string | null; vip: string | null };
export type PmsEventBody =
  | { type: "checkIn"; room: string; reservationId: string; guest: PmsGuest; arrival: string | null; departure: string | null }
  | { type: "checkOut"; room: string; reservationId: string }
  | { type: "guestChange"; room: string; reservationId: string; guest: PmsGuest }
  | { type: "roomMove"; fromRoom: string; toRoom: string; reservationId: string }
  | { type: "resyncStart" }
  | { type: "resyncEnd"; complete: boolean };
export type PmsEvent = PmsEventBody & { seq: number; at: string };
export type LinkState = "off" | "connecting" | "connected" | "error";
export type AdapterType = "none" | "fias" | "ohip";
export type PmsStatus = { adapter: AdapterType; state: LinkState; message: string | null; lastEventAt: string | null; lastResyncAt: string | null };
export interface Adapter { start(): void; stop(): Promise<void>; status(): Omit<PmsStatus, "adapter">; resync(): void; }
export type Emit = (e: PmsEventBody) => void;
