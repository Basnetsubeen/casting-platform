"use client";

import { useState } from "react";
import { hub } from "../../lib/cms-config";

/** Before the hub opens a hotel's root shell: the person proves again that it is them. */
export default function ShellCode({ token, hotel, session, done }: { token: string; hotel: { id: string; name: string }; session: string; done: () => void }) {
  const [code, setCode] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true); setError("");
    try {
      const res = await fetch(`${hub}/api/fleet/hotels/${encodeURIComponent(hotel.id)}/shell`, { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ session, code }) });
      if (res.ok) return done();
      setError(((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? "The hub didn’t answer. Try again.");
      setCode("");
    } catch { setError("The hub didn’t answer. Try again."); } finally { setBusy(false); }
  };
  return <form className="cl-ask" onSubmit={(e) => { e.preventDefault(); void open(); }}>
    <h2>Open a root shell at {hotel.name}</h2>
    <p>It can do anything on that hotel’s device, and nothing can be undone. The audit logs here and at the hotel show that you opened it.</p>
    <label htmlFor="cl-code">Code from your authenticator app</label>
    <div><input id="cl-code" autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" aria-describedby={error ? "cl-code-error" : undefined} aria-invalid={!!error || undefined} />
      <button type="submit" disabled={busy || code.length !== 6}>{busy ? "Checking…" : "Open shell"}</button></div>
    {error && <p id="cl-code-error" role="alert" data-tone="bad">{error}</p>}
  </form>;
}
