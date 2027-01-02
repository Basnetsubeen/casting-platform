"use client";

import { KeyRound } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { hub } from "../../lib/cms-config";
import { passkeyProblem, passkeysWork, usePasskey } from "../../lib/passkey";

type Keys = { keys: { id: string; origin: string }[]; only: boolean; challenge?: string };
/** A passkey only works on the address it was made on. */
const here = (k: Keys | null) => k?.keys.filter((v) => v.origin === window.location.origin).map((v) => v.id) ?? [];

/** Before the hub opens a root shell: the person proves again that it is them. Without a `session`, a visit to a hotel, it is for the hub's own server. */
export default function ShellCode({ token, hotel, session, done }: { token: string; hotel: { id: string; name: string }; session?: string; done: () => void }) {
  const [code, setCode] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  /** Null until the hub answers. The form for a code works without it. */
  const [keys, setKeys] = useState<Keys | null>(null), passkey = passkeysWork() && here(keys).length > 0;
  const url = `${hub}/api/fleet/${session ? `hotels/${encodeURIComponent(hotel.id)}/shell` : "hub-shell"}`;
  const look = useCallback(async () => {
    const res = await fetch(url + (session ? "?session=" + encodeURIComponent(session) : ""), { headers: { Authorization: "Bearer " + token }, cache: "no-store" }).catch(() => null);
    const found = res?.ok ? (await res.json()) as Keys : null;
    setKeys(found);
    return found;
  }, [url, session, token]);
  useEffect(() => { void look(); }, [look]);
  const open = async (proof: { code: string } | { passkey: unknown }) => {
    setBusy(true); setError("");
    try {
      const res = await fetch(url, { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ session, ...proof }) });
      if (res.ok) return done();
      setError(((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? "The hub didn’t answer. Try again.");
      setCode("");
    } catch { setError("The hub didn’t answer. Try again."); } finally { setBusy(false); }
  };
  const withKey = async () => {
    setBusy(true); setError("");
    try {
      // The hub takes each question once, and only for five minutes.
      const now = await look();
      if (!now?.challenge) return setError("The hub didn’t answer. Try again.");
      await open({ passkey: await usePasskey({ challenge: now.challenge, ids: here(now) }) });
    } catch (e) { setError(passkeyProblem(e) ?? ""); } finally { setBusy(false); }
  };
  return <form className="cl-ask" onSubmit={(e) => { e.preventDefault(); void open({ code }); }}>
    <h2>Open a root shell {session ? "at" : "on"} {hotel.name}</h2>
    <p>{session ? "It can do anything on that hotel’s device, and nothing can be undone. The audit logs here and at the hotel show that you opened it."
      : "It can do anything on the server that runs this hub, and through it at every hotel. Nothing can be undone. The audit log shows that you opened it."}</p>
    {passkey && <div className="cl-key"><button type="button" autoFocus disabled={busy} onClick={() => void withKey()}><KeyRound size={17} aria-hidden />{busy ? "Waiting for your device…" : "Use your passkey"}</button></div>}
    {keys?.only ? !passkey && <p role="status">This account uses a passkey, and none works in this browser or on this address.</p> : <>
    <label htmlFor="cl-code">{passkey ? "Or enter the code from your authenticator app" : "Code from your authenticator app"}</label>
    <div><input id="cl-code" autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" aria-describedby={error ? "cl-code-error" : undefined} aria-invalid={!!error || undefined} />
      <button type="submit" disabled={busy || code.length !== 6}>{busy ? "Checking…" : "Open shell"}</button></div></>}
    {error && <p id="cl-code-error" role="alert" data-tone="bad">{error}</p>}
  </form>;
}
