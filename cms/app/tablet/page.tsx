"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Lamp } from "lucide-react";
import Emergency from "./Emergency";
import { speak, t } from "./language";
import { Stay, type Snapshot } from "./Stay";

const endpoint = "/casting-api/api/tablet";
const times = async (id: string) => { const r = await fetch(endpoint + "/times/" + encodeURIComponent(id), { cache: "no-store", signal: AbortSignal.timeout(8000) }); return r.ok ? r.json() : null; };

async function post(path: string, payload: object) {
  const response = await fetch(endpoint + path, {
    method: "POST",
    body: JSON.stringify(payload),
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error((await response.json()).message || "Unable to confirm. Try again.");
}

export default function Page() { return <Emergency><Tablet /></Emergency>; }

function Tablet() {
  const [data, setData] = useState<Snapshot | null>(null);
  const [state, setState] = useState("Loading room…");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    try {
      const res = await fetch(endpoint, { cache: "no-store", signal: AbortSignal.timeout(6500) });
      if (res.status === 401 && id === sequence.current) {
        setData(null);
        setState("setup");
        return;
      }
      if (!res.ok) throw Error();
      const snapshot = await res.json();
      if (id === sequence.current) setData(snapshot);
    } catch {
      if (id === sequence.current) {
        setData(null);
        setState("Reconnecting to the hotel…");
      }
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 7500 + Math.random() * 1000);
    function visibility() {
      if (document.hidden) {
        sequence.current++;
        setData(null);
        setState("Loading room…");
      } else void refresh();
    }
    document.addEventListener("visibilitychange", visibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [refresh]);
  if (!data)
    return (
      <main className="suite centered">
        {state === "setup" ? (
          <form
            className="paper setup"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                await post("/enroll", { code });
                setCode("");
                setError("");
                await refresh();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <Lamp size={36} />
            <h1>Set up this iPad</h1>
            <p>Enter the code from Rooms and devices, Room iPads in the hotel console.</p>
            <input
              aria-label="Setup code"
              autoComplete="off"
              autoCorrect="off"
              maxLength={12}
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-F0-9]/g, ""))}
            />
            <button className="primary" disabled={code.length !== 12 || busy}>
              Connect to room
            </button>
            {error && <p role="alert">{error}</p>}
          </form>
        ) : (
          <p>{t(state)}</p>
        )}
      </main>
    );
  if (!data.stay) {
    speak(data.language);
    return (
      <main className="suite centered">
        <div className="setup">
          <span className="eyebrow">{t("Room {room}", { room: data.room })}</span>
          <h1>{t("Welcome to {hotel}", { hotel: data.hotel })}</h1>
          <p>{t("Room controls and guest services will be ready after check-in.")}</p>
        </div>
      </main>
    );
  }
  return (
    <Stay
      key={data.stay}
      data={data}
      refresh={refresh}
      times={times}
      dispatch={(command) => post("/actions", { stay: data.stay, command })}
    />
  );
}
