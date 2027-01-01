"use client";

import { useCallback, useEffect, useState } from "react";
import { FleetChallenge } from "../components/FleetChallenge";
import { appleProfile } from "../lib/apple-profile";
import { hub } from "../lib/cms-config";
import { fromBase64, saveFile } from "../lib/save-file";
import { newKey, unseal, type Sealed } from "../lib/sealed";

/** What the hotel made, readable only here. */
type Made = { name: string; until: number; file: string; apple?: string; password: string; ca: string | null; server: string | null; ssid: string };
const KEY = "device.key";
const PROBLEMS: Record<string, string> = {
  cancelled: "Sign-in was cancelled.", expired: "That took too long, or started in another browser. Try again.",
  busy: "Many people are adding a phone at this hotel right now. Try again in a minute.",
};

/** Opened from a link or a code at the hotel. Nobody here has an account at the hub, and gets none. */
export default function AddDevice() {
  const [site, setSite] = useState<string | null>(), [providers, setProviders] = useState<{ id: string; label: string }[]>(), [siteKey, setSiteKey] = useState("");
  const [problem, setProblem] = useState(""), [busy, setBusy] = useState(false), [proof, setProof] = useState(""), [attempt, setAttempt] = useState(0), [made, setMade] = useState<Made>(), [waiting, setWaiting] = useState(false);
  const wait = useCallback(async (ticket: string) => {
    setWaiting(true);
    try {
      const own = sessionStorage.getItem(KEY);
      if (!own) throw Error("This started in another tab or browser. Start again here.");
      for (;;) {
        const r = await fetch(hub + "/api/device/wait", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticket }), cache: "no-store" });
        if (r.status === 202) continue;
        const answer = await r.json() as { sealed?: Sealed; refused?: string; message?: string };
        if (!answer.sealed) throw Error(answer.refused ?? answer.message ?? "The hotel didn’t answer. Try again in a few minutes.");
        setMade(await unseal<Made>(own, answer.sealed));
        sessionStorage.removeItem(KEY);
        return;
      }
    } catch (e) { setProblem(e instanceof TypeError ? "The connection was lost. Start again." : (e as Error).message); }
    finally { setWaiting(false); }
  }, []);
  useEffect(() => {
    document.title = "Add your phone";
    setSite(new URLSearchParams(location.search).get("site"));
    const back = new URLSearchParams(location.hash.slice(1)), ticket = back.get("device"), error = back.get("sso_error");
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
    if (error) setProblem(PROBLEMS[error] ?? "Sign-in didn’t work. Try again.");
    if (ticket) void wait(ticket);
    fetch(hub + "/api/auth/sso", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})).then((b: { siteKey?: string; providers?: { id: string; label: string }[] }) => { setSiteKey(b.siteKey ?? ""); setProviders(b.providers ?? []); }, () => setProviders([]));
  }, [wait]);

  const start = async (provider: string) => {
    setBusy(true); setProblem("");
    try {
      const { key, own } = await newKey();
      const r = await fetch(`${hub}/api/auth/sso/${provider}/start`, { method: "POST", redirect: "error", headers: { "content-type": "application/json", ...(siteKey && { "x-fleet-challenge": proof }) }, body: JSON.stringify({ site, key }) });
      const answer = await r.json() as { url?: string; message?: string };
      if (!r.ok || !answer.url) throw Error(answer.message ?? "Sign-in isn’t reachable right now.");
      sessionStorage.setItem(KEY, own);
      location.assign(answer.url);
    } catch (e) { setProblem((e as Error).message); setBusy(false); setProof(""); setAttempt((n) => n + 1); }
  };

  const apple = typeof navigator !== "undefined" && /iPhone|iPad|Macintosh/.test(navigator.userAgent);
  const forApple = made?.apple && made.ca && made.server && <section>
    <h2 className="device-for">iPhone, iPad or Mac</h2>
    <ol className="device-steps"><li><button type="button" className={"btn" + (apple ? " btn-primary" : "")} onClick={() => saveFile(made.name + ".mobileconfig", appleProfile({ name: made.name, apple: made.apple! }, made.ca!, made.server!, made.ssid), "application/x-apple-aspen-config")}>Download the setup file</button></li>
      <li>Open Settings. Choose “Profile Downloaded”, then Install.</li><li>Enter the password above when it asks.</li></ol>
  </section>;
  const forOthers = made && <section>
    <h2 className="device-for">Android or Windows</h2>
    <ol className="device-steps"><li><button type="button" className={"btn" + (apple ? "" : " btn-primary")} onClick={() => saveFile(made.name + ".p12", fromBase64(made.file), "application/x-pkcs12")}>Download the certificate</button></li>
      <li>Open the file and enter the password above. On Android, choose “Wi-Fi certificate”.</li>
      <li>Join {made.ssid ? <strong>{made.ssid}</strong> : "the staff Wi-Fi"}: EAP method TLS, the certificate you just installed, identity <span className="auth-key">{made.name}</span>{made.server && <>, domain <span className="auth-key">{made.server}</span></>}.</li></ol>
  </section>;

  return <main className="auth-screen"><div className="auth-card">
    <p className="auth-property">For hotel staff</p><h1 className="auth-title">{made ? "Your phone is ready to join" : "Add this phone to the staff Wi-Fi"}</h1>
    {problem && <p className="auth-error" role="alert">{problem}</p>}
    {made ? <>
      <p className="auth-note">Keep this page open until you are done. The password and the file are shown only once.</p>
      <div><p className="auth-note">Password for the file</p><p className="auth-key device-word">{made.password}</p><button type="button" className="btn btn-sm" onClick={() => void navigator.clipboard?.writeText(made.password)}>Copy</button></div>
      {apple ? <>{forApple}{forOthers}</> : <>{forOthers}{forApple}</>}
      <p className="auth-note">It works until {new Date(made.until).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" })}. Then open this page again. If you lose the phone, tell the hotel’s manager.</p>
    </> : waiting ? <p className="auth-note" role="status">Signed in. The hotel is making a certificate for this phone. This takes up to half a minute.</p>
    : site === null ? <p className="auth-note">Open the link or scan the code you got at your hotel. It says which hotel this is for.</p>
    : <>
      <p className="auth-note">Sign in with your work account. This phone then gets a certificate of its own, so there is no Wi-Fi password to remember or share.</p>
      {siteKey && <FleetChallenge key={attempt} siteKey={siteKey} onToken={setProof} />}
      {providers?.map((p) => <button key={p.id} type="button" className="btn btn-primary" disabled={busy || !site || (!!siteKey && !proof)} onClick={() => void start(p.id)}>Sign in with {p.label}</button>)}
      {providers?.length === 0 && <p className="auth-note">Work accounts aren’t set up here yet. Ask your hotel’s IT team.</p>}
    </>}
  </div></main>;
}
