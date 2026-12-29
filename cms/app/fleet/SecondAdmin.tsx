import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { api } from "../lib/api";
import { backendUrl } from "../lib/cms-config";
import s from "./adminCentre.module.css";
const path = "/api/fleet/second-admin";
type Pending = { username: string; expires: number; id: string; stage: string };
export function SecondAdmin({ token, revision, reload }: { token: string; revision: number; reload: () => void }) {
  const [status, set] = useState<{ eligible: boolean; pending: Pending | null }>(),
    [error, fail] = useState(""),
    [busy, lock] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    api<NonNullable<typeof status>>(token, path, { signal: c.signal })
      .then(set)
      .catch((e) => {
        if (!c.signal.aborted) fail(e.message);
      });
    return () => c.abort();
  }, [revision, token]);
  const i = status?.pending;
  async function decide(action: string, data?: FormData) {
    if (busy || !i) return;
    lock(true);
    fail("");
    try {
      await api(token, path, {
        method: "POST",
        body: {
          action,
          id: i.id,
          ...(data ? { receipt: String(data.get("receipt")).trim().toUpperCase(), code: data.get("code") } : {}),
        },
      });
      set(undefined);
      reload();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      lock(false);
    }
  }
  return (
    <section className={s.card}>
      <h2>Second administrator</h2>
      {error && <p role="alert">{error}</p>}
      {!status ? (
        <p>Checking enrolment…</p>
      ) : !status.eligible ? (
        <p>
          Host onboarding is available only to a sole authenticator administrator. Use Users for regular access
          changes.
        </p>
      ) : !i ? (
        <>
          <p>
            Verify your colleague’s identity first. On the Fleet host, replace username with their unused account
            name and run this once inside the Fleet API container.
          </p>
          <code>node dist/fleet/invite-second.js username</code>
          <p>
            Send the single-use invitation privately. Your colleague opens <strong>/fleet#join-admin</strong> in a
            separate browser and registers their own authenticator within 15 minutes. Refresh here to review.
          </p>
        </>
      ) : (
        <>
          <p>
            <b>{i.username}</b> · {i.stage} · expires {new Date(i.expires).toLocaleTimeString()}
          </p>
          {i.stage === "verified" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void decide("approve", new FormData(e.currentTarget));
              }}
            >
              <p>
                Confirm the receipt directly with your colleague. Approval grants full Fleet administrator access
                to all hotels.
              </p>
              <div className={s.actions}>
                <label>
                  Colleague’s receipt
                  <input name="receipt" required autoComplete="off" maxLength={12} minLength={12} />
                </label>
                <label>
                  Your fresh authenticator code
                  <input
                    required
                    name="code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                  />
                </label>
                <button className={s.primary} disabled={busy}>
                  Activate second administrator
                </button>
              </div>
            </form>
          )}
          <button disabled={busy} onClick={() => decide("cancel")}>
            Cancel invitation
          </button>
        </>
      )}
    </section>
  );
}
export function JoinAdmin() {
  const [stage, set] = useState<{
      key?: string;
      username?: string;
      token?: string;
      receipt?: string;
      codes?: string[];
    }>({}),
    [busy, lock] = useState(false),
    [error, fail] = useState("");
  async function send(data: FormData) {
    if (busy) return;
    lock(true);
    fail("");
    try {
      const res = await fetch(backendUrl + path + (stage.key ? "/verify" : "/claim"), {
        method: "POST",
        credentials: "omit",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify(
          stage.key
            ? { token: stage.token, code: data.get("code") }
            : { token: String(data.get("invite")).trim(), password: data.get("password") },
        ),
      });
      const result = await res.json();
      if (!res.ok) throw Error(result.message || "Check the invitation.");
      set(result);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      lock(false);
    }
  }
  return (
    <main className="auth-screen">
      <div className={s.hub} style={{ width: "min(92vw,500px)" }}>
        <form
          className={s.card}
          key={stage.key || stage.receipt || "claim"}
          onSubmit={(e) => {
            e.preventDefault();
            void send(new FormData(e.currentTarget));
          }}
        >
          <div className={s.line}>
            <ShieldCheck />
            <span className={s.kicker}>Fleet administration</span>
          </div>
          {error && <p role="alert">{error}</p>}
          {stage.receipt ? (
            <>
              <h1>Awaiting approval</h1>
              <p>Confirm only this receipt with the inviting administrator through a separate trusted channel.</p>
              <strong>{stage.receipt}</strong>
              <p>Save your private recovery codes securely before leaving. They appear only once.</p>
              <code>{stage.codes?.join("  ")}</code>
              <a href="/fleet">Return to sign in</a>
            </>
          ) : stage.key ? (
            <>
              <h1>Connect your authenticator</h1>
              <p>
                Add a time-based account named Fleet · {stage.username}. Enter this private setup key in your
                authenticator app.
              </p>
              <code>{stage.key}</code>
              <label>
                Authenticator code
                <input name="code" inputMode="numeric" required pattern="[0-9]{6}" autoComplete="one-time-code" />
              </label>
              <button className={s.primary} disabled={busy}>
                Verify authenticator
              </button>
            </>
          ) : (
            <>
              <h1>Join Fleet</h1>
              <p>
                Keep this page open until you save your recovery codes. Refreshing after claiming requires a new
                invitation.
              </p>
              <label>
                Invitation code
                <input required name="invite" type="password" autoComplete="off" />
              </label>
              <label>
                New password · 16 characters minimum
                <input
                  required
                  name="password"
                  minLength={16}
                  maxLength={128}
                  type="password"
                  autoComplete="new-password"
                />
              </label>
              <button disabled={busy} className={s.primary}>
                Claim invitation
              </button>
            </>
          )}
        </form>
      </div>
    </main>
  );
}
