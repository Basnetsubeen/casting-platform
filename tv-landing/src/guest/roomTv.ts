import { API_BASE } from "../utils/apiBase";
import { fetchWithTimeout } from "../utils/fetchWithTimeout";

/** Mirrors GET /api/tv/room (backend/src/guest-services/room-state.ts). Dates arrive as ISO strings. */
export type RoomState = {
  express?: { amountCents: number; currency: string; state: "OPEN" | "PENDING" | "PAID" | "POSTED"; expiresAt: string; url: string | null };
  resetId?: string;
  /** The hotel wants this TV in standby. Only while nobody is checked in. */
  standby?: string;
  room: string;
  now: string;
  occupied: boolean;
  canResetCasting?: boolean;
  stay: string | null;
  /** From the guest's booking. */
  language?: string | null;
  options: { id: string; title: string }[];
  requests: { id: string; title: string; note?: string | null; createdAt: string; doneAt: string | null; source: string }[];
  /** Unread only, newest first. */
  messages: { id: string; title: string; body: string; sentAt: string; choices?: string[] }[];
  wakeUp: { at: string; snoozedUntil: string | null; answeredAt: string | null; state: "upcoming" | "ringing" | "answered" | "missed" } | null;
  survey: { id: string; title: string; questions: string[] } | null;
  /** This stay's orders, newest first. Missing from a backend that hasn't been upgraded. */
  orders?: { id: string; number: number; lines: { name: string; qty: number }[]; totalCents: number; currency: string; state: "NEW" | "PREPARING" | "ON_THE_WAY" | "DELIVERED" | "CANCELLED"; createdAt: string; dueAt: string; minibar?: boolean }[];
  currency?: string | null;
  /** What the hotel lets guests book a time for, and what this stay has booked. */
  bookables?: { id: string; name: string; about: string; minutes: number; most: number }[];
  bookings?: { id: string; name: string; at: string; day: string; time: string; people: number }[];
  /** The room's own Wi-Fi password. Null or missing where the hotel doesn't use them. */
  wifi?: { name: string; key: string } | null;
  bill?: "off" | "view" | "checkout";
  /** A check-out asked for in this stay. */
  checkOut?: { state: string; text: string } | null;
  /** Pictures for this guest's group, such as a wedding. */
  album?: { name: string; pictures: { id: string; url: string; title: string }[] } | null;
  /** The hotel gave staff codes for this screen. */
  staff?: boolean;
};

/** Mirrors the command union POST /api/tv/room/actions accepts. */
export type RoomCommand =
  | { type: "reset-casting"; expiresAt: string }
  | { type: "order"; lines: { id: string; qty: number }[]; totalCents: number; note?: string }
  | { type: "cancel-order"; id: string }
  | { type: "book"; bookableId: string; at: string; people: number }
  | { type: "cancel-booking"; id: string }
  | { type: "request"; optionId: string }
  | { type: "write"; text: string }
  | { type: "cancel"; id: string }
  | { type: "read"; id: string; reply?: string }
  | { type: "wake"; at: string | null }
  | { type: "snooze" }
  | { type: "answer" }
  | { type: "survey"; surveyId: string; answers: number[] };

const KEY = "roomTvToken";
const REVOKED = "roomTvRevoked";
export const needsSetup = () => localStorage.getItem(REVOKED) === "1";
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/** Called when this TV is paired or forgotten in this window (other windows get the "storage" event). */
export function onPairingChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const getToken = (): string | null => localStorage.getItem(KEY);

export function forget(): void {
  if (getToken()) localStorage.setItem(REVOKED, "1");
  localStorage.removeItem(KEY);
  notify();
}

export async function pair(code: string): Promise<{ room: string; label: string }> {
  if (!/^\d{6}$/.test(code)) throw new Error("Enter the 6-digit code.");
  const res = await fetchWithTimeout(`${API_BASE}/api/tv/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  }, 10_000);
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.token) throw new Error(body?.message ?? "Could not set up this TV. Try again.");
  localStorage.setItem(KEY, body.token);
  localStorage.removeItem(REVOKED);
  notify();
  return { room: body.room, label: body.label };
}

/** Fetch as this room TV; a 401 means staff removed the TV, so the token is dropped. */
export async function roomFetch(path: string, init: RequestInit = {}, timeoutMs = 10_000): Promise<Response> {
  const token = getToken();
  const res = await fetchWithTimeout(`${API_BASE}${path}`, {
    cache: "no-store",
    ...init,
    headers: { ...(init.headers as Record<string, string> | undefined), "X-Room-Tv": token ?? "" },
  }, timeoutMs);
  if (res.status === 401 && token === getToken()) forget();
  return res;
}
