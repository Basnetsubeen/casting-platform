import { useEffect, useRef, useState } from "react";
import { isBack } from "../utils/mediaUrl";
import { pair } from "./roomTv";
import "./guest.css";

/** Pair this TV to a room with the 6-digit code staff create in the console. Owns the remote while shown. */
export function SetupTvView({ onDone, onCancel, title = "Set up this TV", connect = async (code) => (await pair(code)).room }: { onDone(room: string): void; onCancel(): void; title?: string; connect?(code: string): Promise<string> }) {
  const [digits, setDigits] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef({ digits, busy, onDone, onCancel, connect });
  latest.current = { digits, busy, onDone, onCancel, connect };

  useEffect(() => {
    const onKey = async (e: KeyboardEvent) => {
      e.stopImmediatePropagation();
      e.preventDefault();
      const { digits, busy, onDone, onCancel, connect } = latest.current;
      if (busy) return;
      if (/^[0-9]$/.test(e.key)) {
        if (digits.length < 6) { setDigits(digits + e.key); setError(null); }
      } else if (e.key === "Backspace" || e.key === "ArrowLeft") {
        setDigits(digits.slice(0, -1));
      } else if (isBack(e.key) || e.key === "Back") {
        onCancel();
      } else if (["Enter", "Select", "OK"].includes(e.key) && digits.length === 6 && !e.repeat) {
        setBusy(true);
        try {
          onDone(await connect(digits));
        } catch (err) {
          setError(err instanceof Error ? err.message : "Could not set up this TV. Try again.");
          setDigits("");
        } finally {
          setBusy(false);
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  return (
    <div className="setup-tv">
      <h1 className="setup-tv__title">{title}</h1>
      <p className="setup-tv__hint">Enter the 6-digit code from the hotel console with the number keys, then press OK.</p>
      <div className="setup-tv__digits" aria-label="Setup code">
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} className={`setup-tv__digit${i === digits.length ? " is-focused" : ""}`}>{digits[i] ?? ""}</span>
        ))}
      </div>
      {busy && <p className="setup-tv__hint" role="status">Setting up…</p>}
      {error && <p className="room-overlay__error" role="alert">{error}</p>}
    </div>
  );
}
