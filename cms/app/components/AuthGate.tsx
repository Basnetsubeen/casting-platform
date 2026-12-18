"use client";

import { Building2, Globe2 } from "lucide-react";
import { ControllerRecovery } from "./ControllerRecovery";
import { useState } from "react";
import { propertyName } from "../lib/cms-config";
import { useCmsAuth } from "../providers/CmsAuthProvider";

export default function AuthGate({ children, fleet = false }: { children: React.ReactNode; fleet?: boolean }) {
  const { authState, signIn } = useCmsAuth();
  const [username, setUsername] = useState("admin");
  const [otp, setOtp] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [recovery, recover] = useState(false);
  const [changed, success] = useState(false);

  if (authState === "ready") return <>{children}</>;
  const Crest = fleet ? Globe2 : Building2;
  if (authState === "loading") return <div className="auth-screen" aria-busy="true" />;

  if (recovery && !fleet) return <ControllerRecovery initial={username} close={name => {
    recover(false);
    if (name) { setUsername(name); success(true); }
  }} />;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    success(false);
    setBusy(true);
    setError(await signIn(username, password, otp || undefined));
    setOtp("");
    setBusy(false);
  }

  return (
    <main className={fleet ? "auth-screen auth-fleet" : "auth-screen"}>
      <form className="auth-card" onSubmit={onSubmit}>
        <Crest className="auth-crest" size={40} aria-hidden="true" />
        <p className="auth-property">{fleet ? "Central operations" : propertyName}</p>
        <h1 className="auth-title">{fleet ? "Sign in to the hotel fleet" : "Sign in to the TV server"}</h1>
        <label className="field">
          <span>Username</span>
          <input
            className="input"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoFocus
          />
        </label>
        {fleet && (
          <label className="field">
            <span>Authenticator code</span>
            <input className="input" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}"
              placeholder="Required for recovery operators" maxLength={6}
              value={otp} onChange={e=>setOtp(e.target.value)} />
          </label>
        )}
        {changed && <span role="status">Password changed. Sign in again.</span>}
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        {!fleet && <button className="btn" type="button" disabled={busy} onClick={()=>{
          setPassword(""); setError(null); success(false); recover(true);
        }}>Recover controller password</button>}
      </form>
    </main>
  );
}
