import { useEffect, useState } from "react";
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
  freePlan?: { name: string; durationMinutes: number } | null;
};

type Status = { online: false } | { online: true; planName: string; expiresAt: string };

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
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"code" | "terms" | null>(null);
  const [showTerms, setShowTerms] = useState(false);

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
        setError(await readMessage(res));
        return;
      }
      setStatus((await res.json()) as Status);
    } catch {
      setError("Can't reach the hotel's Wi-Fi service. Try again.");
    } finally {
      setBusy(null);
    }
  }

  if (loadError) {
    return (
      <main className="portal" style={{ fontFamily: FONT_STACK.system }}>
        <section className="portal-card">
          <p role="alert" className="portal-error">{loadError}</p>
        </section>
      </main>
    );
  }
  if (!config || !status) {
    return <main className="portal" aria-busy="true" />;
  }

  const style = {
    "--brand": config.brandColor,
    "--on-brand": textOn(config.brandColor),
    fontFamily: FONT_STACK[config.font] ?? FONT_STACK.system,
    backgroundImage: config.backgroundAssetId ? `url(${API_BASE}/api/portal/assets/${config.backgroundAssetId})` : undefined,
  } as React.CSSProperties;

  return (
    <main className={`portal${config.backgroundAssetId ? " portal-has-image" : ""}`} style={style}>
      <section className="portal-card" aria-labelledby="portal-title">
        {config.logoAssetId && (
          <img className="portal-logo" src={`${API_BASE}/api/portal/assets/${config.logoAssetId}`} alt={config.hotelName} />
        )}
        <h1 id="portal-title" className="portal-title">{config.hotelName}</h1>

        {status.online ? (
          <div className="portal-online" role="status">
            <p className="portal-online-head">You're online</p>
            <p className="portal-muted">{status.planName} · {until(status.expiresAt)}</p>
          </div>
        ) : (
          <>
            {config.welcomeText && <p className="portal-muted">{config.welcomeText}</p>}

            {config.methodCode && (
              <form
                className="portal-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (code.trim()) void signIn({ method: "code", code });
                }}
              >
                <label className="portal-label" htmlFor="portal-code">Access code</label>
                <input
                  id="portal-code"
                  className="portal-input"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  inputMode="text"
                  autoCapitalize="characters"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? "portal-error" : undefined}
                />
                <button className="portal-button" type="submit" disabled={preview || busy !== null || !code.trim()}>
                  {busy === "code" ? "Connecting…" : config.codeButton}
                </button>
              </form>
            )}

            {config.methodCode && config.methodTerms && <div className="portal-or"><span>or</span></div>}

            {config.methodTerms && (
              <div className="portal-terms">
                <button
                  className={config.methodCode ? "portal-button portal-button-quiet" : "portal-button"}
                  type="button"
                  disabled={preview || busy !== null}
                  onClick={() => void signIn({ method: "terms" })}
                >
                  {busy === "terms" ? "Connecting…" : config.termsButton}
                </button>
                <p className="portal-small">
                  {config.freePlan ? `${config.freePlan.name}, ${Math.round(config.freePlan.durationMinutes / 60)} h. ` : ""}
                  <button type="button" className="portal-link" onClick={() => setShowTerms(true)}>Read the terms</button>
                </p>
              </div>
            )}

            {error && <p id="portal-error" role="alert" className="portal-error">{error}</p>}
          </>
        )}
      </section>

      {showTerms && (
        <div className="portal-dialog-backdrop" onClick={() => setShowTerms(false)}>
          <div className="portal-dialog" role="dialog" aria-modal="true" aria-labelledby="portal-terms-title" onClick={(e) => e.stopPropagation()}>
            <h2 id="portal-terms-title" className="portal-dialog-title">Terms of use</h2>
            <div className="portal-dialog-body">{config.termsText}</div>
            <button type="button" className="portal-button" autoFocus onClick={() => setShowTerms(false)}>Close</button>
          </div>
        </div>
      )}
    </main>
  );
}
