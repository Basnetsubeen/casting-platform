import { t, tag } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { isBack } from "../utils/mediaUrl";
import { useRoomState } from "./useRoomState";
import "./guest.css";

const RING_MS = 5 * 60_000;
const LEAD_MS = 2 * 60_000;

/** Soft two-tone chime, ~1 s on and ~1.5 s off, until stopped. Never throws (no AudioContext, autoplay blocked). */
export function useChime(on: boolean) {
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
  const [, setTick] = useState(0); // re-renders only; server time is read fresh below
  const [focus, setFocusState] = useState(0);
  const focusRef = useRef(0); // keys can arrive faster than re-renders
  const setFocus = (f: number) => { focusRef.current = f; setFocusState(f); };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The call the guest just answered or snoozed stays silent even if the follow-up reload fails.
  const [handled, setHandled] = useState<string | null>(null);

  const wake = state?.wakeUp;
  const callKey = wake ? `${wake.at}|${wake.snoozedUntil}` : null;
  const start = wake && !wake.answeredAt && callKey !== handled ? Date.parse(wake.snoozedUntil ?? wake.at) : null;
  // Fresh on every render (polls included), so a call that arrives already near or past its start still rings.
  const serverNow = Date.now() + clockOffsetMs;
  const ringing = paired && start !== null && serverNow >= start && serverNow < start + RING_MS;
  const near = start !== null && serverNow >= start - LEAD_MS && serverNow < start + RING_MS;
  // Messages arrive newest first; show the oldest unread.
  const message = paired && !ringing ? state?.messages[state.messages.length - 1] ?? null : null;

  // Tick every second only near the call so it starts on time; further out, one timeout wakes the ticker.
  useEffect(() => {
    if (start === null) return;
    if (near) {
      const id = window.setInterval(() => setTick((t) => t + 1), 1000);
      return () => window.clearInterval(id);
    }
    const wait = start - LEAD_MS - (Date.now() + clockOffsetMs);
    if (wait <= 0) return; // the call's window has passed
    const id = window.setTimeout(() => setTick((t) => t + 1), wait);
    return () => window.clearTimeout(id);
  }, [start, near, clockOffsetMs]);

  useChime(ringing);

  const shownKey = ringing ? "alarm" : message?.id ?? null;
  useEffect(() => { setFocus(0); setError(null); }, [shownKey]);

  const run = async (command: Parameters<typeof act>[0]) => {
    if (busy) return;
    setBusy(true);
    const key = callKey;
    const result = await act(command);
    setBusy(false);
    if (!("error" in result) && (command.type === "answer" || command.type === "snooze")) setHandled(key);
    setError("error" in result ? result.error : null);
  };

  const buttons: { label: string; run: () => void }[] = ringing
    ? [{ label: t("I'm up"), run: () => void run({ type: "answer" }) }, { label: t("Snooze 10 min"), run: () => void run({ type: "snooze" }) }]
    : !message ? [] : message.choices?.length
      ? [...message.choices.map((reply) => ({ label: reply, run: () => void run({ type: "read", id: message.id, reply }) })), { label: t("Close"), run: () => void run({ type: "read", id: message.id }) }]
      : [{ label: "OK", run: () => void run({ type: "read", id: message.id }) }];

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
        // On a message Back means OK, or Close without an answer; on the alarm the guest must choose.
        buttons[buttons.length - 1].run();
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
            <h2 id="room-overlay-title" className="room-overlay__title">{t("Good morning")}</h2>
            <p className="room-overlay__body">
              {t("It's {time}. Time for your wake-up call.", { time: new Date(serverNow).toLocaleTimeString(tag() ?? "en-US", { hour: "numeric", minute: "2-digit" }) })}
            </p>
          </>
        ) : (
          <>
            <p className="room-overlay__eyebrow">{t("Message from the hotel")}</p>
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
        {error && <p className="room-overlay__error" role="alert">{t(error)}</p>}
      </div>
    </div>
  );
}
