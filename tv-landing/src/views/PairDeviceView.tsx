import { useEffect, useRef, useState } from "react";
import { getOrCreateGuestDeviceId } from "../utils/guestDevice";
import { fetchWithTimeout } from "../utils/fetchWithTimeout";
import { defaultApiBase } from "../utils/apiBase";
import { HotelWebsite } from "./HotelWebsite";

const API_BASE = import.meta.env.VITE_BACKEND_URL ?? defaultApiBase(4000);
const CASTING_PROXY_BASE =
  import.meta.env.VITE_CASTING_PROXY_URL ?? defaultApiBase(4100);

// Production and development both check discovery unless explicitly disabled.
const skipDiscoveryEffective = ["true", "1"].includes(import.meta.env.VITE_SKIP_CASTING_PROXY_DISCOVERY);

type Phase = "form" | "pairing" | "success" | "error";

type Connected = {
  roomNumber: string;
  chromecastIp: string;
  guestSessionId: string;
  proxyToken: string;
  expiresAt?: string;
  websiteUrl?: string | null;
  recovery?: boolean;
  discoveryReceipt?: boolean;
  device: string;
};

/**
 * Phone / laptop page: pair this browser to the room Chromecast.
 * Open via ?pair=1&room=101 or links from the casting QR (includes code when possible).
 */
export function PairDeviceView() {
  const params = new URLSearchParams(window.location.search);
  const [roomNumber, setRoomNumber] = useState(params.get("room") ?? "");
  const [pairingCode, setPairingCode] = useState(params.get("code") ?? "");
  const [phase, setPhase] = useState<Phase>("form");
  const [errorMessage, setErrorMessage] = useState("");
  const [connected, setConnected] = useState<Connected | null>(null);
  const [check, setCheck] = useState<"checking" | "ready" | "failed" | "skipped" | "expired">("checking");
  const [ending, setEnding] = useState(false);
  const [endFailed, setEndFailed] = useState(false);
  const [ended, setEnded] = useState(false);
  const [retry, setRetry] = useState(0);
  const busy = useRef(false);
  const [devHint, setDevHint] = useState<string | null>(null);

  // The appliance serves this app with the Vite dev server, so DEV is true there too; opt in explicitly.
  const showDevTools = import.meta.env.VITE_PAIR_DEV_TOOLS === "1";

  const fillCodeFromApi = async () => {
    const rm = roomNumber.trim();
    if (!rm) {
      setDevHint("Enter a room number first.");
      return;
    }
    setDevHint(null);
    try {
      const r = await fetch(
        `${API_BASE}/api/rooms/${encodeURIComponent(rm)}/pairing-code`,
      );
      const data = await r.json();
      if (!r.ok) {
        setDevHint(data.message ?? "Could not load pairing code.");
        return;
      }
      setPairingCode(data.pairingCode);
      setDevHint(
        `Filled with current code for room ${data.roomNumber} (same as GET /api/rooms/${rm}/pairing-code).`,
      );
    } catch {
      setDevHint("API unreachable — is the backend running on port 4000?");
    }
  };

  useEffect(() => {
    // Keep the scanned code in memory only. Reloading or sharing this page must not reuse it.
    const url = new URL(window.location.href);
    if (url.searchParams.has("code")) {
      url.searchParams.delete("code");
      url.searchParams.set("pair", "1");
      window.history.replaceState(window.history.state, "", url);
    }
  }, []);

  const PAIR_TIMEOUT_MS = 20_000;
  useEffect(() => {
    if (!connected || ending) return;
    const session = connected;
    let timer: number | undefined;
    let expiryTimer: number | undefined;
    const until = Date.parse(session.expiresAt ?? "");
    let pending: AbortController | undefined;
    let attempt = 0;
    let ended = false;
    const cancel = () => {
      window.clearTimeout(timer);
      pending?.abort();
      pending = undefined;
    };
    function expire() {
      ended = true;
      cancel();
      setCheck("expired");
    }
    // Discovery can be offline or disabled. Expiry still applies.
    function checkExpiry() {
      if (!Number.isFinite(until) || ended) return;
      const remaining = until - Date.now();
      if (remaining <= 0) return expire();
      expiryTimer = window.setTimeout(checkExpiry, Math.min(remaining, 2_000_000_000));
    }
    let delivered = false;
    async function discover() {
      if (ended || pending || document.hidden) return;
      const request = pending = new AbortController();
      const timeout = window.setTimeout(() => request.abort(), PAIR_TIMEOUT_MS);
      try {
        const res = await fetch(
          CASTING_PROXY_BASE + "/api/proxy/discovery/" + encodeURIComponent(session.guestSessionId) + (attempt ? "?retry=1" : ""),
          { cache: "no-store", redirect: "error", signal: request.signal, headers: {
            Authorization: "Bearer " + session.proxyToken, "x-guest-device-id": session.device,
          } });
        if (pending !== request) return;
        if ([401, 403, 410].includes(res.status)) return expire();
        if (res.status >= 400 && res.status < 500 && res.status !== 408) return setCheck("failed");
        if (!res.ok) throw Error();
        const mapping = await res.json();
        if (pending !== request) return;
        if (mapping?.roomNumber !== session.roomNumber || mapping?.chromecastIp !== session.chromecastIp)
          return expire();
        if (session.discoveryReceipt && !delivered) {
          const receipt = await fetch(API_BASE + "/api/sessions/" + encodeURIComponent(session.guestSessionId) + "/discovered", {
            method: "POST", cache: "no-store", redirect: "error", signal: request.signal,
            headers: { Authorization: "Bearer " + session.proxyToken, "x-guest-device-id": session.device, "Content-Type": "application/json" },
            body: JSON.stringify({ roomNumber: mapping.roomNumber, chromecastIp: mapping.chromecastIp, retried: attempt > 0 }),
          });
          if (pending !== request) return;
          if ([401, 403, 410].includes(receipt.status)) return expire();
          if (!receipt.ok) throw Error();
          delivered = true;
        }
        setCheck("ready");
        attempt = 0;
        // Stagger checks after a property-wide reconnect. Never repeat a pairing POST.
        timer = window.setTimeout(discover, 55_000 + Math.random() * 10_000);
      } catch {
        if (pending !== request) return;
        if (attempt < 2) {
          setCheck("checking");
          timer = window.setTimeout(discover, 1500 * 2 ** attempt++);
        } else {
          setCheck("failed");
          // A silent proxy may outlast the quick retries. Keep the manual
          // button visible and retry only discovery while this session is live.
          if (session.recovery && attempt < 5) {
            const delay=20_000 * 2 ** (attempt++ - 2);
            timer=window.setTimeout(discover,delay + Math.random()*4000);
          }
        }
      } finally {
        window.clearTimeout(timeout);
        if (pending === request) pending = undefined;
      }
    }
    function resume() {
      if (ended) return;
      if (until <= Date.now()) return expire();
      cancel();
      if (skipDiscoveryEffective) { setCheck("skipped"); return; }
      attempt = 0;
      if (!navigator.onLine) { setCheck("failed"); return; }
      setCheck("checking");
      if (!document.hidden) void discover();
    }
    const offline = () => {
      if (ended) return;
      cancel();
      setCheck("failed");
    };
    window.addEventListener("online", resume);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", resume);
    checkExpiry();
    resume();
    return () => {
      window.clearTimeout(expiryTimer);
      ended = true;
      cancel();
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [connected, retry, ending]);

  const pairAgain = () => {
    setEndFailed(false);
    setPhase("form");
    setPairingCode("");
    setCheck("checking");
    setConnected(null);
    setErrorMessage("");
  };

  const disconnect = async () => {
    if (!connected || busy.current) return;
    busy.current = true;
    setEnding(true);
    setEndFailed(false);
    try {
      const response = await fetchWithTimeout(
        API_BASE + "/api/sessions/" + encodeURIComponent(connected.guestSessionId) + "/end",
        { method: "POST", cache: "no-store", redirect: "error", headers: {
          Authorization: "Bearer " + connected.proxyToken, "x-guest-device-id": connected.device,
        } }, 8000);
      if (response.status !== 204) throw Error();
      pairAgain();
      setEnded(true);
    } catch {
      setEndFailed(true);
    } finally {
      setEnding(false);
      busy.current = false;
    }
  };

  const onPair = async () => {
    setEnded(false);
    const code = pairingCode.trim();
    if (busy.current) return;
    const room = roomNumber.trim();
    if (!room || !/^\d{4}$/.test(code)) {
      setPhase("error");
      setErrorMessage("Enter your room number and the four digits shown on the TV.");
      return;
    }

    setPhase("pairing");
    busy.current = true;

    type PairOk = {
      guestSessionId: string;
      proxyToken: string;
      roomNumber: string;
      chromecastIp: string;
      message?: string;
    };

    let pairPayload: PairOk & Record<string, unknown>;
    try {
      const guestDeviceId = getOrCreateGuestDeviceId();
      const pairRes = await fetchWithTimeout(
        `${API_BASE}/api/pair`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ roomNumber: room, pairingCode: code, guestDeviceId, discoveryReceipt: !skipDiscoveryEffective || undefined }),
        },
        PAIR_TIMEOUT_MS,
      );
      const raw = await pairRes.text();
      try {
        pairPayload = JSON.parse(raw) as PairOk & Record<string, unknown>;
      } catch {
        setPhase("error");
        setErrorMessage(`Unexpected response from API (${pairRes.status}).`);
        return;
      }
      if (!pairRes.ok) {
        setPhase("error");
        setErrorMessage(
          (pairPayload as { message?: string }).message ??
            (pairPayload as { error?: string }).error ??
            `Pairing failed (${pairRes.status}).`,
        );
        return;
      }
      if (!pairPayload?.guestSessionId || !pairPayload.proxyToken || pairPayload.roomNumber !== room || !pairPayload.chromecastIp) {
        setPhase("error");
        setErrorMessage(
          "We could not confirm this room. Scan the latest TV code.",
        );
        return;
      }
      setPairingCode("");
      setConnected({ ...pairPayload, device: guestDeviceId });
      setCheck("checking");
      setPhase("success");
    } catch (e: unknown) {
      const aborted =
        e instanceof DOMException && e.name === "AbortError"
          ? true
          : e instanceof Error && e.name === "AbortError";
      setPhase("error");
      setErrorMessage(
        !showDevTools
          ? "The TV server did not answer. Check that this device is on the hotel Wi-Fi and try again."
          : aborted
          ? `No response from ${API_BASE} within ${PAIR_TIMEOUT_MS / 1000}s. Start the backend on port 4000 (and check VITE_BACKEND_URL — it must be a URL your browser can open, e.g. http://localhost:4000, not http://backend:4000).`
          : `Cannot reach the API at ${API_BASE}. Is it running? (${e instanceof Error ? e.message : "network error"})`,
      );
      return;
    } finally {
      busy.current = false;
    }
  };

  if (phase === "success" && connected) {
    const ready = check === "ready";
    const checking = check === "checking";
    return (
      <div className="pair-shell">
        <main className="pair-card pair-card--success">
          <div role="status" aria-live="polite">
            <p className="pair-kicker">Hotel casting · Room {connected.roomNumber}</p>
            {checking && <div className="pair-progress" aria-hidden="true" />}
            <h1 className="pair-title">{ready ? "Ready to cast" : checking ? "Finding your TV…" :
              check === "skipped" ? "Room paired" : check === "expired" ? "Check your room code" : "TV unavailable"}</h1>
            <p className="pair-lede">{ready ? "Open a supported streaming app, tap Cast and choose your room TV." :
              checking ? "Stay on the hotel Wi-Fi while we check your room connection." :
              check === "expired" ? "Scan the current code on your TV to pair again." :
              check === "skipped" ? "TV discovery is disabled. We could not verify the connection." :
              "Check the hotel Wi-Fi. You can retry the connection without entering your code again."}</p>
          </div>
          {check === "failed" && <button type="button" className="pair-submit" disabled={ending}
            onClick={() => { setCheck("checking"); setRetry(n => n + 1); }}>Retry connection</button>}
          {check !== "expired" && <HotelWebsite url={connected.websiteUrl} auto={ready && !ending} button="pair-submit" stay="pair-restart" />}
          {check === "expired" ? (
            <button type="button" className="pair-submit" onClick={pairAgain}>Enter another code</button>
          ) : (
            <div className="pair-access">
              <p>Ends this phone’s access to TV discovery. Stop any playing video in your streaming app.</p>
              <button type="button" className="pair-restart" disabled={ending} onClick={disconnect}>
                {ending ? "Ending access…" : "End access on this device"}
              </button>
              {endFailed && <p role="alert">Could not confirm disconnection. Check your Wi-Fi and try again.</p>}
            </div>
          )}
          {showDevTools && <p className="pair-success-note">Discovery · {check}</p>}
        </main>
      </div>
    );
  }

  return (
    <div className="pair-shell">

      <main className="pair-card">
        <p className="pair-kicker">Hotel casting</p>
        {ended && <p role="status" className="pair-ended">TV discovery access ended for this device.</p>}
        <h1 className="pair-title">Pair this device</h1>
        <p className="pair-lede">
          Enter your room number and the 4-digit code shown on your TV. Apps on this device
          can then cast to the TV in your room.
        </p>

        <div className="pair-fields">
          <label className="pair-field">
            <span className="pair-label">Room number</span>
            <input
              className="pair-input"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder="e.g. 101"
              disabled={phase === "pairing"}
              value={roomNumber}
              onChange={(e) => setRoomNumber(e.target.value)}
            />
          </label>
          <label className="pair-field">
            <span className="pair-label">Pairing code</span>
            <input
              className="pair-input pair-input--code"
              type="text"
              inputMode="numeric"
              maxLength={4}
              autoComplete="off"
              placeholder="••••"
              disabled={phase === "pairing"}
              value={pairingCode}
              onChange={(e) =>
                setPairingCode(e.target.value.replace(/\D/g, "").slice(0, 4))
              }
            />
          </label>
        </div>

        <button
          type="button"
          className="pair-submit"
          onClick={onPair}
          disabled={phase === "pairing"}
        >
          {phase === "pairing" ? "Pairing…" : "Pair device"}
        </button>

        {phase === "error" && errorMessage ? (
          <p className="pair-status">{errorMessage}</p>
        ) : null}

        <details className="pair-details">
          <summary>How pairing works</summary>
          <p>
            The code on your TV changes every few minutes, so only someone in the room can
            pair. Use the latest code if your session ends.
          </p>
        </details>

        {showDevTools ? (
          <div className="pair-dev">
            <p className="pair-dev-title">Local testing</p>
            <button type="button" className="pair-dev-btn" onClick={fillCodeFromApi}>
              Fill code from API
            </button>
            {devHint ? <p className="pair-dev-hint">{devHint}</p> : null}
            <p className="pair-dev-fine">
              Seed demo: room <strong>101</strong> often uses code <strong>9999</strong> until it
              rotates.
            </p>
          </div>
        ) : null}
      </main>
    </div>
  );
}
