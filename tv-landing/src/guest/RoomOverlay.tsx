import { useEffect, useRef, useState } from "react";
import { isBack } from "../utils/mediaUrl";
import { useRoomState } from "./useRoomState";
import "./guest.css";

const RING_MS = 5 * 60_000;

/** Soft two-tone chime, ~1 s on and ~1.5 s off, until stopped. Never throws (no AudioContext, autoplay blocked). */
function useChime(on: boolean) {
  useEffect(() => {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!on || !Ctx) return;
    let ctx: AudioContext;
    try { ctx = new Ctx(); } catch { return; }
    const ring = () => {
      try {
        void ctx.resume().catch(() => {});
        [660, 880].forEach((freq, i) => {
          const t = ctx.currentTime + i * 0.5;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.value = freq;
          gain.gain.setValueAtTime(0, t);
          gain.gain.linearRampToValueAtTime(0.2, t + 0.05);
          gain.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
          osc.connect(gain).connect(ctx.destination);
          osc.start(t);
          osc.stop(t + 0.5);
        });
      } catch { /* audio is a nicety; the screen still shows the alarm */ }
    };
    ring();
    const id = window.setInterval(ring, 2500);
    return () => { window.clearInterval(id); void ctx.close().catch(() => {}); };
  }, [on]);
}

/** Hotel messages and the wake-up alarm, over any TV screen. While shown it owns the remote. */
export function RoomOverlay() {
  const { state, paired, clockOffsetMs, act } = useRoomState();
  const [now, setNow] = useState(Date.now);
  const [focus, setFocusState] = useState(0);
  const focusRef = useRef(0); // keys can arrive faster than re-renders
  const setFocus = (f: number) => { focusRef.current = f; setFocusState(f); };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const wake = state?.wakeUp;
  const start = wake && !wake.answeredAt ? Date.parse(wake.snoozedUntil ?? wake.at) : null;
  const serverNow = now + clockOffsetMs;
  const ringing = paired && start !== null && serverNow >= start && serverNow < start + RING_MS;
  // Messages arrive newest first; show the oldest unread.
  const message = paired && !ringing ? state?.messages[state.messages.length - 1] ?? null : null;

  // Re-check every second while a call is pending so the alarm starts on time, not on the next poll.
  useEffect(() => {
    if (start === null) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [start]);

  useChime(ringing);

  const shownKey = ringing ? "alarm" : message?.id ?? null;
  useEffect(() => { setFocus(0); setError(null); }, [shownKey]);

  const run = async (command: Parameters<typeof act>[0]) => {
    if (busy) return;
    setBusy(true);
    const result = await act(command);
    setBusy(false);
    setError("error" in result ? result.error : null);
  };

  const buttons: { label: string; run: () => void }[] = ringing
    ? [{ label: "I'm up", run: () => void run({ type: "answer" }) }, { label: "Snooze 10 min", run: () => void run({ type: "snooze" }) }]
    : message ? [{ label: "OK", run: () => void run({ type: "read", id: message.id }) }] : [];

  useEffect(() => {
    if (!shownKey) return;
    const onKey = (e: KeyboardEvent) => {
      e.stopImmediatePropagation();
      e.preventDefault();
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const delta = e.key === "ArrowLeft" ? -1 : 1;
        setFocus(Math.min(Math.max(focusRef.current + delta, 0), buttons.length - 1));
      } else if (["Enter", "Select", "OK"].includes(e.key)) {
        if (!e.repeat) buttons[focusRef.current]?.run();
      } else if ((isBack(e.key) || e.key === "Back") && message) {
        // On a message Back means OK; on the alarm the guest must choose.
        buttons[0].run();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  if (!shownKey) return null;
  return (
    <div className="room-overlay" role="alertdialog" aria-modal="true" aria-labelledby="room-overlay-title">
      <div className={`room-overlay__card${ringing ? " room-overlay__card--alarm" : ""}`}>
        {ringing ? (
          <>
            <h2 id="room-overlay-title" className="room-overlay__title">Good morning</h2>
            <p className="room-overlay__body">
              It's {new Date(serverNow).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}. Time for your wake-up call.
            </p>
          </>
        ) : (
          <>
            <p className="room-overlay__eyebrow">Message from the hotel</p>
            <h2 id="room-overlay-title" className="room-overlay__title">{message!.title}</h2>
            <p className="room-overlay__body">{message!.body}</p>
          </>
        )}
        <div className="room-overlay__actions">
          {buttons.map((b, i) => (
            <button key={b.label} type="button" tabIndex={-1} disabled={busy}
              className={`room-overlay__button${i === focus ? " is-focused" : ""}`} onClick={b.run}>
              {b.label}
            </button>
          ))}
        </div>
        {error && <p className="room-overlay__error" role="alert">{error}</p>}
      </div>
    </div>
  );
}
