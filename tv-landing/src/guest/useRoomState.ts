import { useCallback, useEffect, useRef, useState } from "react";
import { getToken, onPairingChange, roomFetch, type RoomCommand, type RoomState } from "./roomTv";

const POLL_MS = 20_000;

/** The paired room's state, polled every 20 s. Unpaired: no requests at all. */
export function useRoomState() {
  const [token, setToken] = useState(getToken);
  const [state, setState] = useState<RoomState | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const sync = () => setToken(getToken());
    window.addEventListener("storage", sync);
    const off = onPairingChange(sync);
    return () => { window.removeEventListener("storage", sync); off(); };
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await roomFetch("/api/tv/room");
      if (!res.ok) return;
      const next = (await res.json()) as RoomState;
      if (!getToken()) return; // forgotten while this request was in flight
      setClockOffsetMs(Date.parse(next.now) - Date.now());
      setState(next);
    } catch {
      // Keep the last state through network blips.
    }
  }, []);

  useEffect(() => {
    setState(null);
    if (!token) return;
    void load();
    const id = window.setInterval(load, POLL_MS);
    return () => window.clearInterval(id);
  }, [token, load]);

  const act = useCallback(async (command: RoomCommand): Promise<{ ok: true } | { error: string }> => {
    const stay = stateRef.current?.stay;
    if (!stay) return { error: "Guest services open when you check in." };
    try {
      const res = await roomFetch("/api/tv/room/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stay, command }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        return { error: body?.message ?? "Something went wrong. Try again." };
      }
      await load();
      return { ok: true };
    } catch {
      return { error: "Could not reach the hotel system. Try again." };
    }
  }, [load]);

  return { state, paired: token !== null, clockOffsetMs, act };
}
