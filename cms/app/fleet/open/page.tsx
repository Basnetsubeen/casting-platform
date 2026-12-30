"use client";

import { useEffect, useState } from "react";
import "../actions.css";
import AuthGate from "../../components/AuthGate";
import { api } from "../../lib/api";
import { enterRemote, remote } from "../../lib/cms-config";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import "../../shell.css";
import "../fleet.css";

/** Opens one hotel's own console through the hub, in this tab. */
function Connect() {
  const { token } = useCmsAuth(), [error, setError] = useState(""), [name, setName] = useState(""), [again, retry] = useState(0);
  useEffect(() => {
    if (!token) return;
    let on = true;
    setError("");
    const hotelId = new URLSearchParams(window.location.search).get("hotel") ?? "";
    void (async () => {
      try {
        const { session, hotel } = await api<{ session: string; hotel: string }>(token, `/api/fleet/hotels/${encodeURIComponent(hotelId)}/console`, { method: "POST" });
        if (!on) return;
        setName(hotel);
        // The hotel notices within a few seconds. Waiting here means its pages open filled in.
        await api(token, `/api/fleet/remote/${session}/api/auth/me`);
        if (on) enterRemote({ id: session, hotel, hotelId }, new URLSearchParams(window.location.search).get("room"));
      } catch (e) { if (on) setError((e as Error).message); }
    })();
    return () => { on = false; };
  }, [token, again]);
  return <main className="auth-screen auth-fleet"><div className="auth-card">
    <h1 className="auth-title">{error ? "Couldn’t open this hotel" : "Connecting to " + (name || "the hotel") + "…"}</h1>
    {error ? <p className="auth-error" role="alert">{error}</p> : <p role="status">The hotel answers within ten seconds.</p>}
    {error && <button type="button" className="btn btn-primary" onClick={() => retry((v) => v + 1)}>Try again</button>}
    <a className="btn" href="/fleet">Back to the hub</a>
  </div></main>;
}
export default function OpenHotel() {
  // A tab that is still inside another hotel starts from the hub again.
  if (remote) return null;
  return <AuthGate fleet><Connect /></AuthGate>;
}
