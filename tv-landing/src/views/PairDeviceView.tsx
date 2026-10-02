import { useState } from "react";
import { getOrCreateGuestDeviceId } from "../utils/guestDevice";
import { fetchWithTimeout } from "../utils/fetchWithTimeout";
import { defaultApiBase } from "../utils/apiBase";

const API_BASE = import.meta.env.VITE_BACKEND_URL ?? defaultApiBase(4000);
const CASTING_PROXY_BASE =
  import.meta.env.VITE_CASTING_PROXY_URL ?? defaultApiBase(4100);

const FORCE_CAST_PROXY_DISCOVERY =
  import.meta.env.VITE_FORCE_CASTING_PROXY_DISCOVERY === "true" ||
  import.meta.env.VITE_FORCE_CASTING_PROXY_DISCOVERY === "1";

/** Explicit skip, or dev server default (pair works without casting-proxy on 4100). Production runs discovery unless skipped. */
const skipDiscoveryEffective =
  import.meta.env.VITE_SKIP_CASTING_PROXY_DISCOVERY === "true" ||
  import.meta.env.VITE_SKIP_CASTING_PROXY_DISCOVERY === "1" ||
  (import.meta.env.DEV && !FORCE_CAST_PROXY_DISCOVERY);

type Phase = "form" | "pairing" | "success" | "error";

type Connected = {
  roomNumber: string;
  chromecastIp: string;
  /** Casting-proxy discovery outcome, filled in after the guest already sees success. */
  technical: string;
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
  const [devHint, setDevHint] = useState<string | null>(null);

  const showDevTools = import.meta.env.DEV;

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

  const PAIR_TIMEOUT_MS = 20_000;
  const DISCOVERY_TIMEOUT_MS = 12_000;

  const pairAgain = () => {
    setPhase("form");
    setConnected(null);
    setErrorMessage("");
  };

  const onPair = async () => {
    const code = pairingCode.trim();
    if (code.length !== 4) {
      setPhase("error");
      setErrorMessage("Enter all 4 digits of the pairing code.");
      return;
    }

    setPhase("pairing");
    const guestDeviceId = getOrCreateGuestDeviceId();

    type PairOk = {
      guestSessionId: string;
      proxyToken: string;
      roomNumber: string;
      chromecastIp: string;
      message?: string;
    };

    let pairPayload: PairOk & Record<string, unknown>;
    try {
      const pairRes = await fetchWithTimeout(
        `${API_BASE}/api/pair`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pairingCode: code, guestDeviceId }),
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
      if (!pairPayload.guestSessionId || !pairPayload.proxyToken) {
        setPhase("error");
        setErrorMessage(
          "Server paired but returned an incomplete session — check backend logs.",
        );
        return;
      }
    } catch (e: unknown) {
      const aborted =
        e instanceof DOMException && e.name === "AbortError"
          ? true
          : e instanceof Error && e.name === "AbortError";
      setPhase("error");
      setErrorMessage(
        aborted
          ? `No response from ${API_BASE} within ${PAIR_TIMEOUT_MS / 1000}s. Start the backend on port 4000 (and check VITE_BACKEND_URL — it must be a URL your browser can open, e.g. http://localhost:4000, not http://backend:4000).`
          : `Cannot reach the API at ${API_BASE}. Is it running? (${e instanceof Error ? e.message : "network error"})`,
      );
      return;
    }

    // Pairing itself succeeded — show the guest their confirmation now. Casting-proxy
    // discovery is a technical follow-up, not something that should hold up "you're connected."
    setConnected({
      roomNumber: pairPayload.roomNumber,
      chromecastIp: pairPayload.chromecastIp,
      technical: "Checking cast connection…",
    });
    setPhase("success");

    if (skipDiscoveryEffective) {
      const hint = import.meta.env.DEV
        ? "Dev: discovery auto-skipped. Set VITE_FORCE_CASTING_PROXY_DISCOVERY=1 to test port 4100."
        : "Cast-proxy discovery was skipped (see VITE_SKIP_CASTING_PROXY_DISCOVERY).";
      setConnected((c) => (c ? { ...c, technical: hint } : c));
      return;
    }

    try {
      const discoveryRes = await fetchWithTimeout(
        `${CASTING_PROXY_BASE}/api/proxy/discovery/${pairPayload.guestSessionId}`,
        {
          headers: {
            Authorization: `Bearer ${pairPayload.proxyToken}`,
            "x-guest-device-id": guestDeviceId,
          },
        },
        DISCOVERY_TIMEOUT_MS,
      );
      const rawD = await discoveryRes.text();
      let discoveryPayload: { roomNumber?: string; chromecastIp?: string; error?: string };
      try {
        discoveryPayload = JSON.parse(rawD) as typeof discoveryPayload;
      } catch {
        setConnected((c) =>
          c ? { ...c, technical: `Casting-proxy responded with non-JSON (check ${CASTING_PROXY_BASE}).` } : c,
        );
        return;
      }

      if (!discoveryRes.ok) {
        setConnected((c) =>
          c
            ? {
                ...c,
                technical:
                  discoveryPayload.error ??
                  `Discovery returned ${discoveryRes.status}. Start casting-proxy on port 4100.`,
              }
            : c,
        );
        return;
      }

      setConnected((c) =>
        c
          ? {
              roomNumber: discoveryPayload.roomNumber ?? c.roomNumber,
              chromecastIp: discoveryPayload.chromecastIp ?? c.chromecastIp,
              technical: "Ready to cast from supported apps.",
            }
          : c,
      );
    } catch (e: unknown) {
      const aborted =
        e instanceof DOMException && e.name === "AbortError"
          ? true
          : e instanceof Error && e.name === "AbortError";
      setConnected((c) =>
        c
          ? {
              ...c,
              technical: aborted
                ? `The casting proxy at ${CASTING_PROXY_BASE} did not answer within ${DISCOVERY_TIMEOUT_MS / 1000}s (start it on port 4100), or set VITE_SKIP_CASTING_PROXY_DISCOVERY=true while developing.`
                : `Discovery step failed: ${e instanceof Error ? e.message : "unknown error"}`,
            }
          : c,
      );
    }
  };

  if (phase === "success" && connected) {
    return (
      <div className="pair-shell">
        <div className="pair-glow pair-glow--a" aria-hidden />
        <div className="pair-glow pair-glow--b" aria-hidden />
        <div className="pair-noise" aria-hidden />

        <main className="pair-card pair-card--success">
          <div className="pair-check" aria-hidden>
            <svg viewBox="0 0 52 52" fill="none">
              <circle className="pair-check-ring" cx="26" cy="26" r="24" stroke="currentColor" strokeWidth="2.5" />
              <path className="pair-check-mark" d="M15 27l7 7 15-15" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
            </svg>
          </div>
          <p className="pair-kicker">Hotel casting</p>
          <h1 className="pair-title">Connected</h1>
          <p className="pair-lede">
            This device is paired to <strong>Room {connected.roomNumber}</strong>. Open your
            favorite streaming app and tap the Cast icon to start watching.
          </p>

          <p className="pair-success-note">{connected.technical}</p>

          <button type="button" className="pair-submit" onClick={pairAgain}>
            Pair another device
          </button>

          <details className="pair-details">
            <summary>More information</summary>
            <p>
              Your session stays active for this stay. If the TV loses the connection, open
              this page again and re-enter the code shown on screen.
              {showDevTools ? ` Chromecast: ${connected.chromecastIp}.` : ""}
            </p>
          </details>
        </main>
      </div>
    );
  }

  return (
    <div className="pair-shell">
      <div className="pair-glow pair-glow--a" aria-hidden />
      <div className="pair-glow pair-glow--b" aria-hidden />
      <div className="pair-noise" aria-hidden />

      <main className="pair-card">
        <p className="pair-kicker">Hotel casting</p>
        <h1 className="pair-title">Pair this device</h1>
        <p className="pair-lede">
          Enter the <strong>room number</strong> and <strong>4-digit code</strong> shown on
          your in-room TV. Your phone will connect to that room&apos;s Chromecast for casting.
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
          {phase === "pairing" ? "Pairing…" : "Pair & enable cast"}
        </button>

        {phase === "error" && errorMessage ? (
          <p className="pair-status">{errorMessage}</p>
        ) : null}

        <details className="pair-details">
          <summary>How does pairing work?</summary>
          <p>
            The <strong>backend API</strong> (your casting platform on port 4000) stores each
            room&apos;s Chromecast IP and generates a <strong>short-lived 4-digit pairing code</strong>.
            When codes expire, the TV or{" "}
            <code className="pair-code">GET /api/rooms/&lt;room&gt;/pairing-code</code> receives a
            fresh code. After you pair, this browser can tell supported apps where to send video.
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
