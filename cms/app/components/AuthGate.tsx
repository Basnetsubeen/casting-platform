"use client";

import { Building2, Globe2 } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { FleetChallenge } from "./FleetChallenge";
import { ControllerRecovery } from "./ControllerRecovery";
import { useEffect, useState } from "react";
import { backendUrl, leaveRemote, propertyName, remote } from "../lib/cms-config";
import { passkeyProblem, passkeysWork, usePasskey } from "../lib/passkey";
import { useCmsAuth } from "../providers/CmsAuthProvider";

export default function AuthGate({ children, fleet = false }: { children: React.ReactNode; fleet?: boolean }) {
  const { authState, signIn, challenge, verifyCode, cancelChallenge, continueSso, recoveryCodes, finishRecovery, waiting, askWaiting, cancelWaiting } = useCmsAuth();
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [providers, setProviders] = useState<{ id: string; label: string }[]>([]);

  const [siteKey,configure]=useState("");
  const [proof,setProof]=useState("");
  const [attempt,reset]=useState(0);
  const locked=busy||!!siteKey&&!proof;
  function renew(){setProof("");reset(n=>n+1);}
  async function startSso(provider:string){
    if(locked)return;
    setBusy(true);
    try{
      const response=await fetch(backendUrl+"/api/auth/sso/"+provider+"/start",{
        method:"POST",headers:{"x-fleet-challenge":proof},redirect:"error"
      });
      const result=await response.json();
      if(!response.ok||typeof result.url!=="string"||new URL(result.url).protocol!=="https:")throw Error();
      window.location.assign(result.url);
    }catch{
      setError("Work sign-in could not start. Repeat the security check and try again.");
      renew();setBusy(false);
    }
  }

  useEffect(() => {
    if (!fleet || authState !== "signed-out") return;
    const back = new URLSearchParams(window.location.hash.slice(1));
    if (back.has("sso") || back.has("sso_error")) {
      history.replaceState(null, "", window.location.pathname + window.location.search);
      const ticket = back.get("sso");
      if (ticket) void continueSso(ticket).then(setError);
      else setError(SSO_ERRORS[back.get("sso_error") ?? ""] ?? SSO_ERRORS.failed);
    }
    fetch(backendUrl+"/api/auth/sso",{cache:"no-store"})
      .then((r) => (r.ok ? r.json() : { providers: [] }))
      .then((b: { siteKey?:string; providers?: { id: string; label: string }[] }) => {configure(b.siteKey??"");setProviders(b.providers ?? []);})
      .catch(() => setProviders([]));
  }, [fleet, authState, continueSso]);

  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void askWaiting().then((problem) => { if (problem) setError(problem); }), 4_000);
    return () => clearInterval(timer);
  }, [waiting, askWaiting]);

  const [recovery, recover] = useState(false);
  const [changed, success] = useState(false);

  if (authState === "ready") return <>{children}</>;
  const Crest = fleet ? Globe2 : Building2;
  if (authState === "loading") return <div className="auth-screen" aria-busy="true" />;

  if (remote) return <main className="auth-screen"><div className="auth-card">
    <h1 className="auth-title">The connection to {remote.hotel} has ended</h1>
    <button type="button" className="btn btn-primary" onClick={() => leaveRemote(null, "/fleet/open?hotel=" + remote!.hotelId)}>Connect again</button>
    <button type="button" className="btn" onClick={() => leaveRemote(null)}>Back to the hub</button>
  </div></main>;
  if (recovery && !fleet) return <ControllerRecovery initial={username} close={name => {
    recover(false);
    if (name) { setUsername(name); success(true); }
  }} />;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if(locked)return;
    success(false);
    setBusy(true);
    setError(await signIn(username, password,proof));
    renew();
    setPassword("");
    setBusy(false);
  }

  async function onCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(await verifyCode(code));
    setCode("");
    setBusy(false);
  }

  const shell = (title: string, body: React.ReactNode, onFormSubmit?: (e: React.FormEvent) => void) => (
    <main className={fleet ? "auth-screen auth-fleet" : "auth-screen"}>
      <form className="auth-card" onSubmit={onFormSubmit ?? ((e) => e.preventDefault())}>
        <Crest className="auth-crest" size={40} aria-hidden="true" />
        <p className="auth-property">{fleet ? "Central operations" : propertyName}</p>
        <h1 className="auth-title">{title}</h1>
        {body}
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </main>
  );

  if (recoveryCodes) {
    return shell("Save your recovery codes", <>
      <p className="auth-note">Each code signs you in once if you lose your phone. Store them somewhere safe. They won&apos;t be shown again.</p>
      <ol className="auth-codes">{recoveryCodes.map((c) => <li key={c}>{c}</li>)}</ol>
      <button type="button" className="btn btn-sm" onClick={() => navigator.clipboard?.writeText(recoveryCodes.join("\n"))}>
        Copy codes
      </button>
      <button type="button" className="btn btn-primary" onClick={finishRecovery}>I&apos;ve saved these codes</button>
    </>);
  }

  if (waiting) return shell("Waiting for approval", <>
    <p className="auth-note" role="status">Your password is correct, but {username} hasn&apos;t used this browser here before. Ask another administrator to open <strong>Review</strong> and confirm it&apos;s you. This page continues by itself.</p>
    <p className="auth-note">The request ends at {new Date(waiting.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.</p>
    <button type="button" className="btn btn-sm" onClick={() => { setError(null); cancelWaiting(); }}>Use a different account</button>
  </>);

  if (challenge) {
    const setup = challenge.setup, passkey = passkeysWork() ? challenge.passkey : undefined, only = challenge.passkeyOnly;
    const onPasskey = async () => {
      setBusy(true);
      setError(null);
      try { setError(await verifyCode({ passkey: await usePasskey(passkey!) })); } catch (e) { setError(passkeyProblem(e)); } finally { setBusy(false); }
    };
    return shell(setup ? "Set up your authenticator" : passkey || only ? "Confirm it’s you" : "Enter your code", <>
      {passkey && <button type="button" className="btn btn-primary" disabled={busy} autoFocus onClick={() => void onPasskey()}>{busy ? "Waiting for your device…" : "Use your passkey"}</button>}
      {setup ? (
        <>
          <p className="auth-note">Scan this with Microsoft Authenticator, Google Authenticator or a similar app, then enter the 6-digit code it shows.</p>
          <div className="auth-qr"><QRCodeSVG value={setup.uri} size={180} marginSize={2} title="Authenticator setup code" /></div>
          <p className="auth-note">Can&apos;t scan? Enter this key: <code className="auth-key">{setup.key.match(/.{1,4}/g)?.join(" ")}</code></p>
        </>
      ) : (
        <p className="auth-note">{only ? passkey ? "Lost your device? Enter a recovery code." : "This account signs in with a passkey, and none works in this browser or on this address. A recovery code works too."
          : passkey ? "Or enter the 6-digit code from your authenticator app, or a recovery code." : "Open your authenticator app and enter the 6-digit code. Lost your phone? Enter a recovery code."}</p>
      )}
      <label className="field">
        <span>{setup ? "Code from the app" : only ? "Recovery code" : "Code"}</span>
        <input
          className="input"
          inputMode={setup ? "numeric" : "text"}
          autoComplete="one-time-code"
          maxLength={24}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          required
          autoFocus={!passkey}
        />
      </label>
      <button className={passkey ? "btn" : "btn btn-primary"} type="submit" disabled={busy}>
        {busy && !passkey ? "Checking…" : setup ? "Turn on and sign in" : "Sign in"}
      </button>
      <button type="button" className="btn btn-sm" onClick={() => { setError(null); cancelChallenge(); }}>
        Use a different account
      </button>
    </>, onCode);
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
        {changed && <span role="status">Password changed. Sign in again.</span>}
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        {fleet&&siteKey&&<FleetChallenge key={attempt} siteKey={siteKey} onToken={setProof}/>}
        <button className="btn btn-primary" type="submit" disabled={locked}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        {providers.length > 0 && (
          <>
            <p className="auth-or">or</p>
            {providers.map((p) => siteKey?
              <button key={p.id} type="button" className="btn auth-provider" disabled={locked} onClick={()=>void startSso(p.id)}>Sign in with {p.label}</button>:(
              <a key={p.id} className="btn auth-provider" href={`${backendUrl}/api/auth/sso/${p.id}/start`}>
                Sign in with {p.label}
              </a>
            ))}
          </>
        )}
        {!fleet && <button className="btn" type="button" disabled={busy} onClick={()=>{
          setPassword(""); setError(null); success(false); recover(true);
        }}>Recover controller password</button>}
      </form>
    </main>
  );
}

const SSO_ERRORS: Record<string, string> = {
  not_invited: "That account hasn't been added to the hub. Ask an administrator to add your work email.",
  disabled: "This account is disabled.",
  locked: "Too many failed sign-ins. Try again in 15 minutes.",
  expired: "That sign-in took too long or started in another browser. Try again.",
  cancelled: "Sign-in was cancelled.",
  unavailable: "Work sign-in isn't reachable right now. Try again shortly.",
  failed: "Sign-in didn't work. Try again.",
};
