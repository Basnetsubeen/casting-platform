"use client";

import { useEffect, useState } from "react";
import { makePasskey, passkeyProblem, passkeysWork } from "../lib/passkey";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { Icon } from "./icons";

type Mine = { only: boolean; keys: { id: string; name: string; addedAt: string; usedAt: string | null; origin: string }[] };
const day = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });

/** The signed-in person's own passkeys. */
export function PasskeysDialog({ onClose }: { onClose: () => void }) {
  const { token, backendUrl } = useCmsAuth();
  const [mine, setMine] = useState<Mine | null>(null), [step, setStep] = useState<"add" | "codes" | null>(null);
  const [name, setName] = useState(""), [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);

  const ask = async <T,>(method: string, path = "", body?: object): Promise<T> => {
    const res = await fetch(`${backendUrl}/api/auth/passkeys${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body && { "Content-Type": "application/json" }) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000) })
      .catch(() => { throw new Error("Can't reach the hub."); });
    const answer = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
    if (!res.ok || !answer) throw new Error(answer?.message ?? `The hub answered with an error (${res.status}).`);
    return answer;
  };
  const act = async (work: () => Promise<Mine>) => {
    setBusy(true);
    setError(null);
    try { setMine(await work()); setStep(null); setCode(""); setName(""); } catch (e) { setError(e instanceof DOMException ? passkeyProblem(e) : (e as Error).message); } finally { setBusy(false); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void act(() => ask<Mine>("GET")); }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void act(async () => {
      if (step === "codes") return ask<Mine>("PUT", "/only", { only: false, code });
      const start = await ask<Parameters<typeof makePasskey>[0] & { ticket: string }>("POST", "/start", { code });
      return ask<Mine>("POST", "", { ticket: start.ticket, name, made: await makePasskey(start) });
    });
  };

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <div className="dialog passkeys" role="dialog" aria-label="Passkeys">
        <div className="drawer-head" style={{ padding: "16px 20px" }}>
          <div style={{ fontSize: 17, fontWeight: 500 }}>Passkeys</div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
        </div>
        <div className="passkeys-body">
          <p className="muted">Sign in with your fingerprint, face or a security key instead of a code. A fake sign-in page can’t use a passkey.</p>
          {error && <p className="notice notice-error" role="alert">{error}</p>}
          {!mine && !error && <p role="status">Loading…</p>}
          {mine && <>
            {mine.keys.length ? <ul>
              {mine.keys.map((k) => <li key={k.id}>
                <div><strong>{k.name}</strong>
                  <span className="muted">Added {day(k.addedAt)}. {k.usedAt ? `Last used ${day(k.usedAt)}.` : "Not used yet."}{k.origin !== window.location.origin && ` Works only on ${new URL(k.origin).host}.`}</span></div>
                <button type="button" className="btn btn-sm" disabled={busy} aria-label={`Remove ${k.name}`} onClick={() => { if (window.confirm(`Remove ${k.name}? It can no longer sign you in.`)) void act(() => ask<Mine>("DELETE", "/" + k.id)); }}>Remove</button>
              </li>)}
            </ul> : <p>You have no passkeys.</p>}
            {step ? <form onSubmit={submit}>
              {step === "add" && <label className="field"><span>Name for this device</span>
                <input className="input" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Work laptop" autoFocus /></label>}
              <label className="field"><span>Code from your authenticator app</span>
                <input className="input" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} title="Six digits" value={code} onChange={(e) => setCode(e.target.value)} autoFocus={step === "codes"} /></label>
              <div className="passkeys-actions">
                <button type="button" className="btn btn-sm" onClick={() => { setStep(null); setError(null); setCode(""); }}>Cancel</button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? "Waiting…" : step === "add" ? "Continue" : "Accept codes again"}</button>
              </div>
            </form> : <>
              {passkeysWork() ? <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => { setError(null); setStep("add"); }}>Add a passkey</button>
                : <p className="notice">Passkeys need a secure (https) address and a current browser.</p>}
              {!!mine.keys.length && <div className="passkeys-only">
                <strong>{mine.only ? "Only passkeys sign you in" : "Codes still sign you in"}</strong>
                <p className="muted">{mine.only ? "Codes from your app are refused. Your recovery codes still work." : "A fake page could still ask you for a code. Stop accepting codes once your passkey works. Keep your recovery codes, or add a second passkey."}</p>
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { setError(null); if (mine.only) setStep("codes"); else void act(() => ask<Mine>("PUT", "/only", { only: true })); }}>{mine.only ? "Accept codes again" : "Stop accepting codes"}</button>
              </div>}
            </>}
          </>}
        </div>
      </div>
    </>
  );
}
