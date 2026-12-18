import { useEffect, useState } from "react";
import { KeyRound } from "lucide-react";
import type { Client } from "./Dashboard";

type Approval = { approval?: string; reviewed?: boolean; expires: number };
type Hotel = {
  id: string;
  name: string;
  enabled: boolean;
  recovery?: "ready" | "review" | "restricted" | "unconfigured";
};

export function RecoveryApproval({ hotel, call }: { hotel: Hotel; call: Client }) {
  const review = hotel.recovery === "review";
  const [result, show] = useState<Approval>();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(
      () => {
        show(undefined);
        fail("Approval expired. Generate a fresh request on the site controller.");
      },
      Math.max(0, result.expires - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [result]);

  async function approve(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const username = String(data.get("username")).trim();
    if (
      busy ||
      !window.confirm(
        (review ? "Record an independent review for " : "Approve a password reset for ") +
          username +
          " at " +
          hotel.name +
          " (" +
          hotel.id +
          ")?",
      )
    )
      return;
    fail("");
    wait(true);
    try {
      const response = await call("/" + hotel.id + "/recovery", {
        username,
        challenge: String(data.get("challenge")).trim(),
        ticket: data.get("ticket"),
        currentPassword: data.get("currentPassword"),
      });
      show(response as unknown as Approval);
    } catch (e) {
      fail(e instanceof Error ? e.message : "Approval failed.");
    } finally {
      (form.elements.namedItem("currentPassword") as HTMLInputElement).value = "";
      wait(false);
    }
  }
  return (
    <article className="fl-panel">
      <h3>
        <KeyRound size={20} /> Controller password recovery
      </h3>
      {!hotel.enabled ? (
        <p>Enroll this hotel before approving requests.</p>
      ) : hotel.recovery === "restricted" ? (
        <p>Only the designated fleet super admin can approve a reset.</p>
      ) : hotel.recovery !== "ready" && !review ? (
        <p>
          Recovery is off. Configure a signing key, super admin and independent reviewer with separate
          authenticators. Install the public key on the controller.
        </p>
      ) : result?.reviewed ? (
        <p role="status">
          Review recorded. The super admin must submit identical details by{" "}
          {new Date(result.expires).toLocaleTimeString()}.
        </p>
      ) : result ? (
        <>
          <p role="status">
            Paste this once on the controller before {new Date(result.expires).toLocaleTimeString()}. Keep the
            approval private.
          </p>
          <label>
            One-time approval
            <input readOnly value={result.approval} onFocus={(e) => e.target.select()} />
          </label>
          <button className="fl-btn" onClick={() => show(undefined)}>
            Hide approval
          </button>
        </>
      ) : (
        <form onSubmit={approve}>
          <p>
            {review
              ? "Verify the ticket independently. Your review alone cannot reset a password."
              : "An independent reviewer must submit the same details first. Reviews last five minutes."}{" "}
            Verify the request with site staff. On the controller sign-in page, choose Recover controller password.
            Check the site ID matches <b>{hotel.id}</b>.
          </p>
          <div className="fl-flex">
            <label>
              Controller username
              <input name="username" autoComplete="off" required maxLength={40} />
            </label>
            <label>
              Support ticket
              <input name="ticket" placeholder="INC-1234" required minLength={4} maxLength={64} />
            </label>
          </div>
          <label>
            Request code
            <input name="challenge" autoComplete="off" autoCapitalize="none" spellCheck={false} required />
          </label>
          <label>
            Your fleet password
            <input name="currentPassword" type="password" autoComplete="current-password" required />
          </label>
          <button className="fl-btn fl-primary" disabled={busy}>
            {busy ? "Checking…" : review ? "Record review" : "Approve recovery"}
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </article>
  );
}
