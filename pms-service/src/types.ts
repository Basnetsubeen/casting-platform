export type PmsGuest = { title: string | null; firstName: string | null; lastName: string; language: string | null; vip: string | null };
export type PmsEventBody =
  | { type: "checkIn"; room: string; reservationId: string; guest: PmsGuest; arrival: string | null; departure: string | null }
  | { type: "checkOut"; room: string; reservationId: string }
  | { type: "guestChange"; room: string; reservationId: string; guest: PmsGuest; departure?: string | null }
  | { type: "roomMove"; fromRoom: string; toRoom: string; reservationId: string }
  | { type: "resyncStart" }
  | { type: "resyncEnd"; complete: boolean };
export type PmsEvent = PmsEventBody & { seq: number; at: string };
export type LinkState = "off" | "connecting" | "connected" | "error";
export type AdapterType = "none" | "fias" | "ohip";
export type PmsStatus = { adapter: AdapterType; state: LinkState; message: string | null; lastEventAt: string | null; lastResyncAt: string | null };
/** `unsent` surely never reached the bill and may be tried again. `unsure` may have. */
export type ChargeResult = { result: "posted" | "refused" | "unsent" | "unsure"; message?: string };
export type Charge = { number: number; room: string; reservationId: string | null; amountCents: number; currency: string; text: string };
export type Stay = { room: string; reservationId: string };
export type BillItem = { day: string | null; text: string; amountCents: number };
/** What the guest may see, and its total. `more`: the PMS left out older lines; the total still counts them. */
export type BillResult = { result: "ok"; items: BillItem[]; balanceCents: number; currency: string | null; more: boolean } | { result: "refused" | "unsent"; message?: string };
/** `accepted`: the PMS started it. The guest has left only when a check-out event arrives. `unsure`: it may have started. */
export type CheckOutResult = { result: "accepted" | "unsent" | "unsure"; message?: string } | { result: "refused"; reason: "balance" | "date" | "unpaid" | "other"; message?: string };
export interface Adapter { bill(s: Stay): Promise<BillResult>; checkOut(s: Stay & { balanceCents: number }): Promise<CheckOutResult>; charge(c: Charge): Promise<ChargeResult>; start(): void; stop(): Promise<void>; status(): Omit<PmsStatus, "adapter">; resync(): void; }
export type Emit = (e: PmsEventBody) => void;
