import { useEffect, useRef, useState } from "react";
import { defaultApiBase } from "../utils/apiBase";
import { fetchWithTimeout } from "../utils/fetchWithTimeout";
import "./portal.css";

const API_BASE = import.meta.env.VITE_BACKEND_URL ?? defaultApiBase(4000);

export type PortalConfig = {
  hotelName: string;
  logoAssetId: string | null;
  backgroundAssetId: string | null;
  brandColor: string;
  font: "system" | "serif" | "rounded" | "mono";
  welcomeText: string;
  termsText: string;
  termsButton: string;
  codeButton: string;
  methodTerms: boolean;
  methodCode: boolean;
  layout: "card" | "cover" | "split";
  theme: "light" | "dark";
  showSpeed: boolean;
  freeNote: string;
  codeHeading: string;
  codeHint: string;
  onlineText: string;
  logoSize?: number;
  logoAlign?: "left" | "center" | "right";
  logoPlate?: boolean;
  showHotelName?: boolean;
  backgroundFocusX?: number;
  backgroundFocusY?: number;
  backgroundDim?: number;
  freePlan?: { name: string; durationMinutes: number; downKbps?: number; upKbps?: number } | null;
};

type Status = { online: false } | { online: true; planName: string; expiresAt: string; downKbps?: number };

// Bundled stacks only: a guest who isn't online yet can't download web fonts.
const FONT_STACK: Record<PortalConfig["font"], string> = {
  system: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  serif: '"Iowan Old Style", Georgia, "Times New Roman", serif',
  rounded: 'ui-rounded, "SF Pro Rounded", "Nunito", system-ui, sans-serif',
  mono: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
};

function luminance(hex: string): number {
  const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = ch.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** White text on the brand colour when it reaches 4.5:1, otherwise near-black. */
export function textOn(hex: string): string {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return "#fff";
  return 1.05 / (luminance(hex) + 0.05) >= 4.5 ? "#fff" : "#111418";
}

/** "30 minutes", "2 hours", "1.5 hours", "3 days". */
export function freeFor(minutes: number): string {
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  if (minutes % 1440 === 0) return `${minutes / 1440} ${minutes === 1440 ? "day" : "days"}`;
  const h = Math.round((minutes / 60) * 10) / 10;
  return `${h} ${h === 1 ? "hour" : "hours"}`;
}

/** "Up to 10 Mbps"; tc limits are in kbit/s. */
export function speed(kbps: number): string {
  return `Up to ${+(kbps / 1000).toFixed(1)} Mbps`;
}

function until(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (d.toDateString() === now.toDateString()) return `Online until ${time}`;
  if (d.toDateString() === tomorrow.toDateString()) return `Online until ${time} tomorrow`;
  return `Online until ${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
}

async function readMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { message?: string } | null;
  return body?.message ?? "Something went wrong. Try again.";
}

const WifiIcon = () => (
  <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    <path d="M2 8.8a15 15 0 0 1 20 0" />
    <path d="M5 12.6a10 10 0 0 1 14 0" />
    <path d="M8.5 16.3a5 5 0 0 1 7 0" />
    <circle cx="12" cy="20" r="1" fill="currentColor" stroke="none" />
  </svg>
);

/**
 * Captive portal sign-in page (?view=portal). With &preview=1 it renders a config sent by the
 * console over postMessage and never signs anyone in.
 */
export function PortalView() {
  const preview = new URLSearchParams(window.location.search).get("preview") === "1";
  const [config, setConfig] = useState<PortalConfig | null>(null);
  const [status, setStatus] = useState<Status | null>(preview ? { online: false } : null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<{ method: "code" | "terms"; text: string } | null>(null);
  const [busy, setBusy] = useState<"code" | "terms" | null>(null);
  const [showTerms, setShowTerms] = useState(false);
  const termsLinkRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (preview) {
      const onMessage = (e: MessageEvent) => {
        // Same host as this page (the console's preview frame); the port differs.
        if (new URL(e.origin).hostname !== window.location.hostname) return;
        if (e.data?.type === "portal-preview") setConfig(e.data.config as PortalConfig);
      };
      window.addEventListener("message", onMessage);
      window.parent?.postMessage({ type: "portal-preview-ready" }, "*");
      return () => window.removeEventListener("message", onMessage);
    }
    Promise.all([
      fetchWithTimeout(`${API_BASE}/api/portal/config`, undefined, 10_000).then((r) => r.json() as Promise<PortalConfig>),
      fetchWithTimeout(`${API_BASE}/api/portal/status`, undefined, 10_000).then((r) => r.json() as Promise<Status>),
    ])
      .then(([c, s]) => {
        setConfig(c);
        setStatus(s);
      })
      .catch(() => setLoadError("Can't reach the hotel's Wi-Fi service. Check you're connected to the hotel network and reload."));
  }, [preview]);

  useEffect(() => {
    if (!showTerms) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setShowTerms(false);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      // Give keyboard and screen-reader users their place back when the sheet closes.
      termsLinkRef.current?.focus();
    };
  }, [showTerms]);

  async function signIn(body: { method: "terms" } | { method: "code"; code: string }) {
    if (preview) return;
    setBusy(body.method);
    setError(null);
    try {
      const res = await fetchWithTimeout(
        `${API_BASE}/api/portal/signin`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
        15_000,
      );
      if (!res.ok) {
        setError({ method: body.method, text: await readMessage(res) });
        return;
      }
      setStatus((await res.json()) as Status);
    } catch {
      setError({ method: body.method, text: "Can't reach the hotel's Wi-Fi service. Try again." });
    } finally {
      setBusy(null);
    }
  }

  if (loadError) {
    return (
      <main className="portal portal-layout-card" style={{ fontFamily: FONT_STACK.system }}>
        <section className="portal-card portal-card-plain">
          <p role="alert" className="portal-error">{loadError}</p>
        </section>
      </main>
    );
  }
  if (!config || !status) {
    return <main className="portal portal-layout-card" aria-busy="true" />;
  }

  const style = {
    "--brand": config.brandColor,
    "--on-brand": textOn(config.brandColor),
    fontFamily: FONT_STACK[config.font] ?? FONT_STACK.system,
    "--photo": config.backgroundAssetId ? `url(${API_BASE}/api/portal/assets/${config.backgroundAssetId})` : undefined,
    "--focus": `${config.backgroundFocusX ?? 50}% ${config.backgroundFocusY ?? 50}%`,
    "--dim": (config.backgroundDim ?? 35) / 100,
    "--logo-size": `${config.logoSize ?? 52}px`,
  } as React.CSSProperties;

  const both = config.methodCode && config.methodTerms;
  const layout = config.layout ?? "card";
  const free = config.freePlan;
  const showSpeed = config.showSpeed !== false;

  const hasLogo = Boolean(config.logoAssetId);
  // With a logo, the logo's position sets the whole header's alignment so name and logo stay together.
  const align = hasLogo ? (config.logoAlign ?? "left") : "left";
  const brand = (
    <div className={`portal-brand portal-brand-${align}`}>
      {hasLogo ? (
        <span className={`portal-logo-wrap${config.logoPlate ? " portal-logo-plate" : ""}`}>
          <img className="portal-logo" src={`${API_BASE}/api/portal/assets/${config.logoAssetId}`} alt={config.showHotelName === false ? config.hotelName : ""} />
        </span>
      ) : (
        <span className="portal-badge"><WifiIcon /></span>
      )}
      <h1 id="portal-title" className={`portal-title${hasLogo && config.showHotelName === false ? " visually-hidden" : ""}`}>{config.hotelName}</h1>
      {!status.online && config.welcomeText && <p className="portal-welcome">{config.welcomeText}</p>}
    </div>
  );

  return (
    <main
      className={`portal portal-layout-${layout} portal-theme-${config.theme === "dark" ? "dark" : "light"}${config.backgroundAssetId ? " portal-has-image" : ""}`}
      style={style}
    >
      {layout !== "card" && (
        <div className="portal-scene">
          <header className="portal-scene-text">{brand}</header>
        </div>
      )}
      <section className={layout === "card" ? "portal-card" : "portal-panel"} aria-labelledby="portal-title">
        {layout === "card" && <header className="portal-hero">{brand}</header>}

        <div className="portal-body">
          {status.online ? (
            <div className="portal-online" role="status">
              <span className="portal-online-mark" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
              </span>
              <p className="portal-online-head">You're online</p>
              <p className="portal-online-plan">{status.planName}</p>
              <p className="portal-muted">{until(status.expiresAt)}</p>
              {showSpeed && status.downKbps ? <p className="portal-muted">{speed(status.downKbps)}</p> : null}
              {config.onlineText && <p className="portal-small">{config.onlineText}</p>}
            </div>
          ) : (
            <>
              {config.methodTerms && (
                <div className="portal-option">
                  <div className="portal-option-head">
                    <p className="portal-option-title">{free?.name ?? "Free Wi-Fi"}</p>
                  </div>
                  {free && (
                    <div className="portal-chips">
                      <span className="portal-chip">Free for {freeFor(free.durationMinutes)}</span>
                      {showSpeed && free.downKbps ? <span className="portal-chip portal-chip-soft">{speed(free.downKbps)}</span> : null}
                    </div>
                  )}
                  {config.freeNote && <p className="portal-muted portal-option-note">{config.freeNote}</p>}
                  <label className="portal-check">
                    <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                    <span className="portal-check-box" aria-hidden="true" />
                    <span>
                      I agree to the{" "}
                      <button type="button" ref={termsLinkRef} className="portal-link" onClick={(e) => { e.preventDefault(); setShowTerms(true); }}>terms of use</button>
                    </span>
                  </label>
                  <button
                    className="portal-button"
                    type="button"
                    disabled={preview || busy !== null || !agreed}
                    onClick={() => void signIn({ method: "terms" })}
                  >
                    {busy === "terms" ? "Connecting…" : config.termsButton}
                  </button>
                </div>
              )}

              {both && <div className="portal-or"><span>{config.codeHeading || "Have an access code?"}</span></div>}

              {config.methodCode && (
                <form
                  className="portal-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (code.trim()) void signIn({ method: "code", code });
                  }}
                >
                  {!both && <label className="portal-label" htmlFor="portal-code">{config.codeHeading || "Access code"}</label>}
                  <div className="portal-code-row">
                    <input
                      id="portal-code"
                      className="portal-input"
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      placeholder="Enter code"
                      aria-label="Access code"
                      inputMode="text"
                      autoCapitalize="characters"
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck={false}
                      aria-invalid={error?.method === "code"}
                      aria-describedby={error?.method === "code" ? "portal-error" : undefined}
                    />
                    <button
                      className={both ? "portal-button portal-button-outline" : "portal-button"}
                      type="submit"
                      disabled={preview || busy !== null || !code.trim()}
                    >
                      {busy === "code" ? "Connecting…" : config.codeButton}
                    </button>
                  </div>
                  {config.codeHint && <p className="portal-small">{config.codeHint}</p>}
                </form>
              )}

              {error && <p id="portal-error" role="alert" className="portal-error">{error.text}</p>}
            </>
          )}
        </div>
      </section>

      {showTerms && (
        <div className="portal-dialog-backdrop" onClick={() => setShowTerms(false)}>
          <div className="portal-dialog" role="dialog" aria-modal="true" aria-labelledby="portal-terms-title" onClick={(e) => e.stopPropagation()}>
            <div className="portal-dialog-head">
              <h2 id="portal-terms-title" className="portal-dialog-title">Terms of use</h2>
              <button type="button" className="portal-dialog-close" aria-label="Close" onClick={() => setShowTerms(false)}>×</button>
            </div>
            <div className="portal-dialog-body">{config.termsText}</div>
            <div className="portal-dialog-actions">
              {config.methodTerms && (
                <button type="button" className="portal-button" autoFocus onClick={() => { setAgreed(true); setShowTerms(false); }}>
                  I agree
                </button>
              )}
              <button type="button" className="portal-button portal-button-quiet" autoFocus={!config.methodTerms} onClick={() => setShowTerms(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
