import { bindPlayback } from "../utils/liveUnlock";
import { canSleep, sleep } from "../utils/standby";
import { useSyncExternalStore } from "react";
import { getToken, onPairingChange, roomFetch, type RoomCommand, type RoomState } from "./roomTv";

const POLL_MS = 20_000;

// One store for the whole page: every screen sees the same state, one poll loop runs while any screen listens,
// and an action reloads it for all of them at once.
type Snapshot = { generation: number; token: string | null; state: RoomState | null; clockOffsetMs: number };
let snap: Snapshot = { generation: 0, token: getToken(), state: null, clockOffsetMs: 0 };
const listeners = new Set<() => void>();
let seq = 0;
let lastRoom: Pick<RoomState, "room" | "stay"> | null = null;
let timer: number | undefined;
// Permit short Wi-Fi gaps, but never leave messages, keys or live playback
// visible indefinitely when the appliance cannot tell us about a checkout.
let privacyTimer: number | undefined;
const cancelPrivacyTimer = () => window.clearTimeout(privacyTimer);
function hideStay() {
  cancelPrivacyTimer();
  if (!snap.state) return;
  bindPlayback(null);
  set({ generation: snap.generation + 1, state: null, clockOffsetMs: 0 });
}
let offPairing: (() => void) | undefined;

const set = (next: Partial<Snapshot>) => { snap = { ...snap, ...next }; listeners.forEach((l) => l()); };

async function load() {
  const mine = ++seq;
  try {
    const res = await roomFetch("/api/tv/room" + (canSleep() ? "?standby=1" : ""));
    if (!res.ok) {
      if (mine === seq && res.status === 409) hideStay();
      if (mine === seq && [401, 403, 404].includes(res.status)) {
        bindPlayback(null);
        set({ generation: snap.generation + (lastRoom ? 1 : 0), state: null, clockOffsetMs: 0 });
        lastRoom = null;
      }
      return;
    }
    const next = (await res.json()) as RoomState;
    // A newer request started meanwhile (or the TV was forgotten): this answer is stale.
    if (mine !== seq || !getToken()) return;
    cancelPrivacyTimer();
    if (next.occupied) privacyTimer = window.setTimeout(hideStay, 60_000);
    const reset = !!next.resetId && next.resetId !== snap.state?.resetId;
    const changed = reset || (lastRoom && (lastRoom.room !== next.room || lastRoom.stay !== next.stay));
    if (reset) bindPlayback(null);
    if (!snap.state || !lastRoom || changed) bindPlayback(next.stay);
    if (changed) {
      const current = new URL(window.location.href);
      if (current.searchParams.get("view") !== "meeting") {
        const q = new URLSearchParams({ view: "tv", room: next.room });
        const tv = current.searchParams.get("tv");
        if (tv) q.set("tv", tv);
        try { window.history.replaceState(null, "", "?" + q); }
        catch { /* Restricted TV browsers must still clear the previous screen. */ }
      }
    }
    lastRoom = { room: next.room, stay: next.stay };
    set({ generation: snap.generation + (changed ? 1 : 0), state: next, clockOffsetMs: Date.parse(next.now) - Date.now() });
    if (next.standby && !next.occupied) void sleep(next.standby);
  } catch {
    // Keep the last state through network blips.
  }
}

/** Follows pairing changes: a new or dropped token clears the old state and restarts the poll. Unpaired: no requests. */
function sync() {
  const token = getToken();
  if (token === snap.token && (timer !== undefined) === (token !== null)) return;
  window.clearInterval(timer);
  timer = undefined;
  seq++;
  cancelPrivacyTimer();
  if (token !== snap.token) bindPlayback(null);
  lastRoom = null;
  set({ generation: snap.generation + (token !== snap.token ? 1 : 0), token, state: null, clockOffsetMs: 0 });
  if (!token) return;
  void load();
  timer = window.setInterval(load, POLL_MS);
}

function refreshRoom() {
  if (snap.token && !document.hidden) void load();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener("storage", sync);
    window.addEventListener("online", refreshRoom);
    document.addEventListener("visibilitychange", refreshRoom);
    offPairing = onPairingChange(sync);
    sync();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    cancelPrivacyTimer();
    window.removeEventListener("storage", sync);
    window.removeEventListener("online", refreshRoom);
    document.removeEventListener("visibilitychange", refreshRoom);
    offPairing?.();
    window.clearInterval(timer);
    timer = undefined;
    seq++;
    lastRoom = null;
    snap = { generation: 0, token: getToken(), state: null, clockOffsetMs: 0 };
  };
}

// Before anyone subscribes, follow the stored token so the first render already knows whether the TV is paired.
const getSnapshot = () => {
  if (!listeners.size && snap.token !== getToken()) snap = { generation: 0, token: getToken(), state: null, clockOffsetMs: 0 };
  return snap;
};

async function act(command: RoomCommand): Promise<{ ok: true } | { error: string }> {
  const stay = snap.state?.stay;
  if (!stay) return { error: "Guest services open when you check in." };
  try {
    const res = await roomFetch("/api/tv/room/actions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stay, command }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      void load(); // e.g. "This stay has ended." — pick up the new stay at once
      return { error: body?.message ?? "Something went wrong. Try again." };
    }
    await load();
    return { ok: true };
  } catch {
    return { error: "Could not reach the hotel system. Try again." };
  }
}

/** The paired room's state, polled every 20 s and shared by every screen that uses it. */
export function useRoomState() {
  const { generation, token, state, clockOffsetMs } = useSyncExternalStore(subscribe, getSnapshot);
  return { generation, state, paired: token !== null, clockOffsetMs, act, refresh: load };
}
