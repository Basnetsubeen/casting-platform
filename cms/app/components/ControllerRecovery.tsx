import { useEffect, useState } from "react";
import { KeyRound } from "lucide-react";
import { useCmsAuth } from "../providers/CmsAuthProvider";

type RequestCode = { site: string; username: string; expires: number; challenge: string };

export function ControllerRecovery({ initial, close }: { initial: string; close: (name?: string) => void }) {
  const { backendUrl } = useCmsAuth();
  const [code, setCode] = useState<RequestCode>();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [name, setName] = useState(initial);
  useEffect(() => {
    if (!code) return;
    const timer = setTimeout(
      () => {
        setCode(undefined);
        fail("Your request expired. Generate another code.");
      },
      Math.max(0, code.expires - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [code]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    const newPassword = String(data.get("newPassword"));
    if (code && newPassword !== data.get("confirm")) return fail("The new passwords do not match.");
    fail("");
    wait(true);
    try {
      const response = await fetch(backendUrl + "/api/auth/recovery/" + (code ? "complete" : "request"), {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          code
            ? {
                username: code.username,
                challenge: code.challenge,
                approval: String(data.get("approval")).trim(),
                newPassword,
              }
            : { username: name },
        ),
      });
      if (response.status === 204 && code) return close(code.username);
      const result = await response.json();
      if (!response.ok || !result.challenge) return fail(result.message || "Recovery unavailable.");
      setCode(result);
    } catch {
      fail("Cannot reach the controller. Check your connection.");
    } finally {
      wait(false);
    }
  }
  return (
    <main className="auth-screen">
      <form className="auth-card" onSubmit={submit}>
        <KeyRound className="auth-crest" size={36} />
        <p className="auth-property">Site administrator</p>
        <h1 className="auth-title">Recover access</h1>
        {!code ? (
          <>
            <span>Generate a ten-minute request for your fleet super admin. Keep this window open.</span>
            <label className="field">
              Controller username
              <input
                className="input"
                value={name}
                required
                autoComplete="username"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          </>
        ) : (
          <>
            <span>
              Open Fleet, then Site access, for <b>{code.site}</b>. Approve <b>{code.username}</b> before{" "}
              {new Date(code.expires).toLocaleTimeString()}.
            </span>
            <label className="field">
              Request code
              <textarea
                rows={3}
                className="input"
                readOnly
                value={code.challenge}
                onFocus={(e) => e.target.select()}
              />
            </label>
            <label className="field">
              One-time approval
              <input
                className="input"
                name="approval"
                required
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="none"
              />
            </label>
            <label className="field">
              New controller password
              <input
                className="input"
                name="newPassword"
                type="password"
                autoComplete="new-password"
                minLength={15}
                maxLength={128}
                required
              />
            </label>
            <label className="field">
              Repeat controller password
              <input
                className="input"
                name="confirm"
                type="password"
                autoComplete="new-password"
                minLength={15}
                maxLength={128}
                required
              />
            </label>
            <span>Use at least 15 characters. Saving ends all sessions for this account.</span>
          </>
        )}
        {error && (
          <span className="auth-error" role="alert">
            {error}
          </span>
        )}
        <button className="btn btn-primary" disabled={busy}>
          {busy ? "Working…" : code ? "Save new password" : "Generate request"}
        </button>
        <button className="btn" type="button" disabled={busy} onClick={() => close()}>
          Back to sign in
        </button>
      </form>
    </main>
  );
}
