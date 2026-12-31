import { useState } from "react";
import type { Client } from "./Dashboard";

type Impact = {
  fingerprint: string;
  affected: number;
  grants: number;
  mode: "single" | "review" | "ready" | "restricted" | "unconfigured";
  accounts: { username: string; role: string; active: boolean; gain: number; lose: number; retained: number }[];
};

export const reviewMessage = "Review recorded. The designated administrator has five minutes to apply the same change. No hotels have moved.";

// Mount with a key derived from the selection and destination. Any edit discards the preview.
export function TransferReview({ call, path, body, disabled, busy, lock, done, label }: {
  call: Client; path: string; body: object; disabled: boolean; busy: boolean;
  lock: (busy: boolean) => void; done: (reviewed: boolean) => void; label: string;
}) {
  const [plan, show] = useState<Impact>();
  const [error, fail] = useState("");
  const restricted = plan?.mode === "restricted" || plan?.mode === "unconfigured";
  async function send() {
    lock(true);
    fail("");
    try {
      const result = await call(path, { ...body, review: plan?.fingerprint ?? "preview" },
        AbortSignal.timeout(35000)) as unknown as Impact & { reviewed?: boolean };
      if (!plan) {
        if (!result.fingerprint || !Array.isArray(result.accounts)) throw Error("The fleet service did not return an access preview.");
        show(result);
      } else {
        show(undefined);
        done(result.reviewed === true);
      }
    } catch (e) {
      show(undefined);
      fail((e as Error).message);
    } finally { lock(false); }
  }
  return <div className="fo-review">
    {plan && <section aria-label="Access preview">
      <strong role="status">{plan.affected} {plan.affected === 1 ? "hotel" : "hotels"} changing · {plan.grants} support {plan.grants === 1 ? "grant" : "grants"} ending</strong>
      <p>Moving a hotel invalidates pending SSH and password reset approvals. Existing relay access may last up to 60 seconds.</p>
      {plan.accounts.length ? <>
        <p>Hotel counts by account. Kept shows explicit site assignments that still apply. Check these with the new operator.</p>
        <div className="fo-impact"><table><thead><tr><th>Account</th><th>Gain</th><th>Lose</th><th>Kept</th></tr></thead>
          <tbody>{plan.accounts.map((a) => <tr key={a.username}><th scope="row">{a.username}
            <small>{a.role.replaceAll("_", " ").toLowerCase()}{!a.active && " · inactive"}</small></th>
            <td>{a.gain || "–"}</td><td>{a.lose || "–"}</td><td>{a.retained || "–"}</td></tr>)}</tbody></table></div>
      </> : <p>No account gains or losses. No direct assignments carry over.</p>}
      <p>Review ID <code>{plan.fingerprint.slice(0, 16)}</code></p>
      {plan.mode === "review" && <p>The administrator must apply this exact change within five minutes.</p>}
      {plan.mode === "ready" && <p>Match the review ID with the designated reviewer before applying.</p>}
      {plan.mode === "single" && plan.affected > 0 && <p>Single administrator approval is active.</p>}
      {restricted && <p role="alert">{plan.mode === "unconfigured" ? "Configure both approval accounts and MFA first." : "Only the designated reviewer and administrator can submit this change."}</p>}
    </section>}
    {error && <p role="alert">{error}</p>}
    <button type="button" className="btn btn-primary" disabled={busy || disabled || restricted} onClick={send}>
      {busy ? "Checking…" : !plan ? "Preview access" : plan.mode === "review" ? "Record review" : label}
    </button>
    {plan && <button type="button" className="btn" disabled={busy} onClick={() => show(undefined)}>Cancel preview</button>}
  </div>;
}
