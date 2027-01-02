import { useEffect, useRef, useState } from "react";
import { defaultApiBase } from "../utils/apiBase";
import { fetchWithTimeout } from "../utils/fetchWithTimeout";
import { retryDelay } from "../utils/useLiveData";
import { HotelWebsite } from "./HotelWebsite";
import { Passpoint } from "./Passpoint";
import { PortalWelcome } from "./PortalWelcome";
import { setPreview, t, useLanguage } from "../i18n";
import { TextSignIn, type TextCountry } from "./TextSignIn";
import "@fontsource/newsreader/latin-400.css";
import "@fontsource/dm-sans/latin-400.css";
import "@fontsource/dm-sans/latin-600.css";
import "./portal.css";

const API_BASE = import.meta.env.VITE_BACKEND_URL ?? defaultApiBase(4000);

type Method = "terms" | "room" | "code" | "sms";
type Plan = { id: string; name: string; description?: string; priceCents: number; durationMinutes: number; downKbps?: number };
type RoomSignIn = { method: "room"; room: string; surname: string; planId?: string; promo?: string; agreedCents?: number };
type Block = { title: string; text: string; url: string; imageAssetId: string | null };

export type PortalConfig = {
  termsIntro?: string;
  termsTitle?: string;
  termsAccept?: string;
  planHeading?: string;
  headlineFont?: PortalConfig["font"];
  headline?: string;
  helpHeading?: string;
  helpText?: string;
  termsLabel?: string;
  roomLabel?: string;
  codeLabel?: string;
  codePlaceholder?: string;
  roomField?: string;
  surnameField?: string;
  onlineHeading?: string;
  castHeading?: string;
  castNote?: string;
  menusHeading?: string;
  pagesHeading?: string;
  tvHeading?: string;
  showNetwork?: boolean;
  showHelp?: boolean;
  welcomeTv?: boolean;
  primaryMethod?: "terms" | "room" | "code";
  buttonShape?: "pill" | "soft" | "square";
  websiteUrl?: string | null;
  /** Guests sign in on the brand's own page, somewhere else. */
  brand?: boolean;
  /** The language the hotel's own words are in, and wording for others. */
  language?: string;
  translations?: Record<string, Partial<Record<string, string>>>;
  currency?: string;
  /** This device may sign itself back in. */
  remember?: boolean;
  plans?: Plan[];
  blocksHeading?: string;
  blocks?: Block[];
  hotelName: string;
  networkName?: string;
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
  methodRoom?: boolean;
  /** A code by text message, to a phone in one of these countries. */
  methodSms?: boolean;
  textCountries?: TextCountry[];
  roomHeading?: string;
  roomButton?: string;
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
  welcomeCast?: boolean;
  welcomeMenus?: boolean;
  welcomePages?: boolean;
  freePlan?: { name: string; durationMinutes: number; downKbps?: number; upKbps?: number } | null;
};

type Status = { online: false } | { online: true; planName: string; expiresAt: string; downKbps?: number; liveTv?: boolean; passpoint?: boolean; data?: { usedMb: number; totalMb: number; per: "DAY" | "STAY"; slowed: boolean } | null };

// Bundled stacks only: a guest who isn't online yet can't download web fonts.
const FONT_STACK: Record<PortalConfig["font"], string> = {
  system: '"DM Sans", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  serif: '"Newsreader", "Iowan Old Style", Georgia, "Times New Roman", serif',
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

function gb(mb: number): string {
  return mb >= 1000 ? `${+(mb / 1000).toFixed(1)} GB` : `${Math.round(mb)} MB`;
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

/** The hotel's words in the guest's language. Anything not translated stays as the hotel wrote it. */
function speak(config: PortalConfig, language: string): PortalConfig {
  const words = Object.entries(config.translations?.[language] ?? {}).filter(([, text]) => text);
  return { ...config, ...Object.fromEntries(words) };
}
const RIGHT_TO_LEFT = ["ar"];
const languageName = (code: string) => new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;

export function price(cents: number, currency = "USD"): string {
  return cents ? new Intl.NumberFormat(undefined, { style: "currency", currency }).format(cents / 100) : "Free";
}

const WifiIcon = () => (
  <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    <path d="M2 8.8a15 15 0 0 1 20 0" />
    <path d="M5 12.6a10 10 0 0 1 14 0" />
    <path d="M8.5 16.3a5 5 0 0 1 7 0" />
    <circle cx="12" cy="20" r="1" fill="currentColor" stroke="none" />
  </svg>
);

/** What the brand's page sent back in the address, once. It is taken out, so a reload can't send it again. */
function takeAnswer() {
  const url = new URL(window.location.href), q = url.searchParams, nonce = q.get("nonce");
  if (!nonce) return null;
  const answer = { nonce, plan: q.get("plan") ?? "", exp: q.get("exp") ?? "", sig: q.get("sig") ?? "" };
  for (const k of Object.keys(answer)) q.delete(k);
  window.history.replaceState(null, "", url.pathname + url.search);
  return answer;
}

/**
 * Captive portal sign-in page (?view=portal). With &preview=1 it renders a config sent by the
 * console over postMessage and never signs anyone in.
 */
export function PortalView({ go = (url) => window.location.replace(url) }: { go?: (url: string) => void }) {
  const preview = new URLSearchParams(window.location.search).get("preview") === "1";
  const [loaded, setConfig] = useState<PortalConfig | null>(null);
  const [language, setLanguage] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(preview ? { online: false } : null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [room, setRoom] = useState("");
  const [surname, setSurname] = useState("");
  const [planId, setPlanId] = useState<string | null>(null);
  const [promo, setPromo] = useState("");
  const [offer, setOffer] = useState<{ text: string; priceCents: number } | null>(null);
  const [error, setError] = useState<{ method: Method; text: string } | null>(null);
  const [busy, setBusy] = useState<Method | null>(null);
  const [justSignedIn, setJustSignedIn] = useState(false);
  const [selected, setSelected] = useState<Method | null>(null);
  const [brandNote, setBrandNote] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"terms" | "help" | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const languages = [...new Set([loaded?.language ?? "en", ...Object.keys(loaded?.translations ?? {})])];
  const spoken = language ?? navigator.languages?.map((l) => l.slice(0, 2).toLowerCase()).find((l) => languages.includes(l)) ?? languages[0];
  // Our own words on this page, in the language the hotel's words are shown in.
  useLanguage();
  useEffect(() => setPreview(spoken), [spoken]);
  const config = loaded && speak(loaded, spoken);

  useEffect(() => {
    if (preview) {
      const onMessage = (e: MessageEvent) => {
        // Same host as this page (the console's preview frame); the port differs.
        if (e.source !== window.parent || e.origin === "null" || new URL(e.origin).hostname !== window.location.hostname) return;
        if (e.data?.type !== "portal-preview") return;
        const next = e.data.config as PortalConfig;
        setConfig(next);
        setSelected(previous => e.data.method ?? previous);
        setStatus(e.data.connected ? {
          online: true, planName: next.freePlan?.name ?? "Guest Wi-Fi",
          expiresAt: new Date(Date.now() + (next.freePlan?.durationMinutes ?? 1440) * 60000).toISOString(),
          downKbps: next.freePlan?.downKbps, liveTv: true,
        } : { online: false });
      };
      window.addEventListener("message", onMessage);
      window.parent?.postMessage({ type: "portal-preview-ready" }, "*");
      return () => window.removeEventListener("message", onMessage);
    }
    // Retries by itself (2 s, 4 s, 8 s …): the guest may have opened the page while the phone was still joining.
    let cancelled = false;
    let timer: number | undefined;
    let failures = 0;
    const json = async <T,>(path: string) => {
      const r = await fetchWithTimeout(`${API_BASE}${path}`, undefined, 10_000);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return (await r.json()) as T;
    };
    const load = () =>
      Promise.all([json<PortalConfig>("/api/portal/config"), json<Status>("/api/portal/status")]).then(async ([c, s]): Promise<[PortalConfig, Status]> => {
        if (s.online) return [c, s];
        const answer = takeAnswer();
        if (answer) {
          const r = await post("/api/portal/brand", answer);
          if (r.ok) { setJustSignedIn(true); return [c, (await r.json()) as Status]; }
          setBrandNote(await readMessage(r));
          return [c, s];
        }
        if (c.brand) return [await toBrand(c), s];
        if (!c.remember) return [c, s];
        // Not being remembered only means signing in as usual.
        const back = await fetchWithTimeout(`${API_BASE}/api/portal/return`, { method: "POST" }, 10_000).then((r) => (r.ok ? (r.json() as Promise<Status>) : s)).catch(() => s);
        return [c, back];
      }).then(
        ([c, s]) => {
          if (cancelled) return;
          setConfig(c);
          setStatus(s);
          setLoadError(null);
        },
        () => {
          if (cancelled) return;
          failures += 1;
          setLoadError("Can't reach the hotel's Wi-Fi service yet. Make sure you're on the hotel Wi-Fi; this page keeps trying.");
          timer = window.setTimeout(load, retryDelay(failures, 30_000));
        },
      );
    load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [preview]);

  useEffect(() => {
    if (sheet) dialog.current?.showModal();
    else dialog.current?.close();
  }, [sheet]);

  useEffect(() => {
    if (config) document.title = config.hotelName + " · Wi-Fi";
  }, [config?.hotelName]);

  const post = (path: string, body: object) => fetchWithTimeout(`${API_BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, 15_000);
  /** Opens the brand's page. When it has just stopped answering, the hotel's own way in comes back instead. */
  async function toBrand(c: PortalConfig): Promise<PortalConfig> {
    const r = await post("/api/portal/brand/start", { back: window.location.origin });
    if (r.ok) { go(((await r.json()) as { url: string }).url); return c; }
    const again = await fetchWithTimeout(`${API_BASE}/api/portal/config`, undefined, 10_000);
    return again.ok ? ((await again.json()) as PortalConfig) : c;
  }

  async function askText(country: string, number: string) {
    setBusy("sms");
    setError(null);
    try {
      const res = await post("/api/portal/sms", { country, number });
      if (!res.ok) setError({ method: "sms", text: await readMessage(res) });
      return res.ok;
    } catch {
      setError({ method: "sms", text: "Can't reach the hotel's Wi-Fi service. Try again." });
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function signIn(body: { method: "terms" } | { method: "sms"; code: string } | { method: "code"; code: string } | RoomSignIn) {
    if (preview || busy) return;
    setBusy(body.method);
    setError(null);
    try {
      const res = await fetchWithTimeout(
        `${API_BASE}/api/portal/signin`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
        15_000,
      );
      if (res.status === 409) {
        const answer = (await res.json()) as { message: string; priceCents: number };
        setOffer({ text: answer.message, priceCents: answer.priceCents });
        return;
      }
      setOffer(null);
      if (!res.ok) {
        setError({ method: body.method, text: await readMessage(res) });
        return;
      }
      setStatus((await res.json()) as Status);
      setJustSignedIn(true);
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
    "--headline": FONT_STACK[config.headlineFont ?? "serif"],
    "--corners": config.buttonShape === "square" ? "3px" : config.buttonShape === "soft" ? "14px" : "100px",
    "--on-brand": textOn(config.brandColor),
    fontFamily: FONT_STACK[config.font] ?? FONT_STACK.system,
    "--photo": config.backgroundAssetId ? `url(${API_BASE}/api/portal/assets/${config.backgroundAssetId})` : undefined,
    "--focus": `${config.backgroundFocusX ?? 50}% ${config.backgroundFocusY ?? 50}%`,
    "--dim": (config.backgroundDim ?? 35) / 100,
    "--logo-size": `${config.logoSize ?? 52}px`,
  } as React.CSSProperties;

  const free = config.freePlan;
  const plans = config.plans ?? [];
  const plan = plans.find((p) => p.id === planId) ?? plans[0];
  const sells = plans.some((p) => p.priceCents > 0);
  const roomSignIn = (agreedCents?: number) => {
    if (!room.trim() || !surname.trim()) return;
    void signIn({ method: "room", room, surname, ...(plan && { planId: plan.id }), ...(sells && promo.trim() && { promo: promo.trim() }), ...(agreedCents !== undefined && { agreedCents }) });
  };
  const enabled: Record<Method, boolean> = {
    terms: !!(config.methodTerms && free),
    room: !!config.methodRoom,
    code: config.methodCode,
    sms: !!config.methodSms && !!config.textCountries?.length,
  };
  const methods = (["terms", "room", "code", "sms"] as const).filter(m => enabled[m]);
  const preferred = selected ?? config.primaryMethod ?? "terms";
  const method = enabled[preferred] ? preferred : methods[0];
  const labels = { terms: config.termsLabel || "Free Wi-Fi", room: config.roomLabel || "Room", code: config.codeLabel || "Access code", sms: "Text me" };
  const agreement = (
    <label className="portal-check">
      <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
      <span className="portal-check-box" aria-hidden="true" />
      <span>
        {config.termsIntro || "I agree to the"}{" "}
        <button type="button" className="portal-link" onClick={(e) => { e.preventDefault(); setSheet("terms"); }}>{config.termsTitle || "terms of use"}</button>
      </span>
    </label>
  );
  const layout = config.layout ?? "card";
  const showSpeed = config.showSpeed !== false;
  const showTerms = sheet === "terms";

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
        null
      )}
      <h1 id="portal-title" className={`portal-title${hasLogo && config.showHotelName === false ? " visually-hidden" : ""}`}>{config.hotelName}</h1>
      {!status.online && config.headline !== "" && <p className="portal-headline">{config.headline ?? "Welcome."}</p>}
      {!status.online && config.welcomeText && <p className="portal-welcome">{config.welcomeText}</p>}
    </div>
  );

  return (
    <main
      className={`portal portal-layout-${layout} portal-theme-${config.theme === "dark" ? "dark" : "light"}${config.backgroundAssetId ? " portal-has-image" : ""}`}
      style={style}
      lang={spoken}
      dir={RIGHT_TO_LEFT.includes(spoken) ? "rtl" : undefined}
    >
      {layout !== "card" && (
        <div className="portal-scene">
          <header className="portal-scene-text">{brand}</header>
        </div>
      )}
      <section className={layout === "card" ? "portal-card" : "portal-panel"} aria-labelledby="portal-title">
        {layout === "card" && <header className="portal-hero">{brand}</header>}

        <div className="portal-body">
          {languages.length > 1 && (
            <select className="portal-language" aria-label="Language" value={spoken} onChange={(e) => setLanguage(e.target.value)}>
              {languages.map((l) => <option key={l} value={l} lang={l}>{languageName(l)}</option>)}
            </select>
          )}
          {config.showNetwork !== false && config.networkName && (
            <div className="portal-network"><WifiIcon />{config.networkName}</div>
          )}
          {status.online ? (
            <div className="portal-online" role="status">
              <span className="portal-online-mark" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
              </span>
              <p className="portal-online-head">{config.onlineHeading || "You're online"}</p>
              <p className="portal-online-plan">{status.planName}</p>
              <p className="portal-muted">{until(status.expiresAt)}</p>
              {showSpeed && status.downKbps ? <p className="portal-muted">{speed(status.downKbps)}</p> : null}
              {status.data && <div className="portal-data">
                <p className="portal-muted">{gb(status.data.usedMb)} of {gb(status.data.totalMb)} used{status.data.per === "DAY" ? " today" : ""}</p>
                <span className="portal-meter" aria-hidden="true"><i style={{ width: Math.min(100, (100 * status.data.usedMb) / status.data.totalMb) + "%" }} /></span>
                {status.data.slowed && <p className="portal-small">{status.data.per === "DAY" ? "You’re still online, at a lower speed until midnight." : "You’re still online, at a lower speed for the rest of your stay."}</p>}
              </div>}
              {config.onlineText && <p className="portal-small">{config.onlineText}</p>}
              {status.liveTv && config.welcomeTv !== false && <a className="portal-button" aria-disabled={preview} href={preview ? undefined : "?view=live"}>{config.tvHeading || "Watch hotel TV"}</a>}
              {status.passpoint && !preview && <Passpoint apiBase={API_BASE} />}
              <HotelWebsite url={config.websiteUrl} auto={justSignedIn} button="portal-button" stay="portal-link" />
              <PortalWelcome
                labels={config}
                preview={preview}
                apiBase={API_BASE}
                cast={config.welcomeCast !== false}
                showMenus={config.welcomeMenus !== false}
                showPages={config.welcomePages !== false}
              />
              {!!config.blocks?.length && <Offers heading={config.blocksHeading} blocks={config.blocks} preview={preview} />}
            </div>
          ) : (
            <>
              {methods.length > 1 && (
                <div className="portal-methods" role="group" aria-label="Sign-in method">
                  {methods.map(m => (
                    <button type="button" key={m} aria-pressed={m === method} disabled={!!busy}
                      onClick={() => { setSelected(m); setError(null); setOffer(null); }}>
                      <MethodIcon method={m} />{labels[m]}
                    </button>
                  ))}
                </div>
              )}
              {config.brand && !preview && <div className="portal-option">
                {brandNote ? <p className="portal-error" role="alert">{brandNote}</p> : <p className="portal-muted portal-option-note">Opening the sign-in page…</p>}
                <button type="button" className="portal-button" onClick={() => void toBrand(config).then(setConfig, () => setBrandNote("Can't reach the hotel's Wi-Fi service. Try again."))}>Continue to sign in</button>
              </div>}
              {!methods.length && !config.brand && <p className="portal-error" role="alert">Wi-Fi access is currently unavailable. Please contact reception.</p>}
              {method === "terms" && (
                <div className="portal-option">
                  {(config.planHeading || methods.length === 1 || free?.name !== labels.terms) && (
                    <p className="portal-option-title">{config.planHeading || free?.name}</p>
                  )}
                  {free && (
                    <div className="portal-chips">
                      <span className="portal-chip"><DetailIcon clock />Free for {freeFor(free.durationMinutes)}</span>
                      {showSpeed && free.downKbps ? <span className="portal-chip portal-chip-soft"><DetailIcon />{speed(free.downKbps)}</span> : null}
                    </div>
                  )}
                  {config.freeNote && <p className="portal-muted portal-option-note">{config.freeNote}</p>}
                  {agreement}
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

              {method === "room" && offer && (
                <div className="portal-offer" role="alertdialog" aria-labelledby="portal-offer">
                  <p id="portal-offer" className="portal-option-title">{offer.text}</p>
                  <button type="button" className="portal-button" autoFocus disabled={busy !== null} onClick={() => roomSignIn(offer.priceCents)}>{busy ? "Connecting…" : "Agree and connect"}</button>
                  <button type="button" className="portal-quiet" disabled={busy !== null} onClick={() => setOffer(null)}>Change</button>
                </div>
              )}
              {method === "room" && !offer && (
                <form
                  className="portal-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    roomSignIn();
                  }}
                >
                  <p className="portal-label">{config.roomHeading || "Staying with us?"}</p>
                  <div className="portal-room-row">
                    <label className="portal-field">
                      <span className="portal-field-label">{config.roomField || "Room"}</span>
                      <input
                        className="portal-input"
                        value={room}
                        onChange={(e) => setRoom(e.target.value)}
                        maxLength={20}
                        autoComplete="off"
                        aria-invalid={error?.method === "room"}
                        aria-describedby={error?.method === "room" ? "portal-error" : undefined}
                      />
                    </label>
                    <label className="portal-field">
                      <span className="portal-field-label">{config.surnameField || "Surname"}</span>
                      <input
                        className="portal-input"
                        value={surname}
                        onChange={(e) => setSurname(e.target.value)}
                        autoComplete="family-name" maxLength={80}
                        autoCapitalize="words"
                        spellCheck={false}
                        aria-invalid={error?.method === "room"}
                        aria-describedby={error?.method === "room" ? "portal-error" : undefined}
                      />
                    </label>
                  </div>
                  {(plans.length > 1 || sells) && (
                    <fieldset className="portal-plans">
                      <legend className="portal-field-label">{config.planHeading || "Choose your Wi-Fi"}</legend>
                      {plans.map((p) => (
                        <label key={p.id} className="portal-plan">
                          <input type="radio" name="plan" checked={p === plan} onChange={() => { setPlanId(p.id); setError(null); }} />
                          <span className="portal-plan-name">{p.name}</span>
                          <span className="portal-plan-price">{price(p.priceCents, config.currency)}</span>
                          <span className="portal-plan-note">{[p.description, freeFor(p.durationMinutes), showSpeed && p.downKbps && speed(p.downKbps)].filter(Boolean).join(", ")}</span>
                        </label>
                      ))}
                    </fieldset>
                  )}
                  {sells && (
                    <label className="portal-field">
                      <span className="portal-field-label">Promotion code</span>
                      <input className="portal-input" value={promo} onChange={(e) => setPromo(e.target.value)} maxLength={20} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
                    </label>
                  )}
                  <button
                    className="portal-button"
                    type="submit"
                    disabled={preview || busy !== null || !room.trim() || !surname.trim()}
                  >
                    {busy === "room" ? "Connecting…" : config.roomButton || "Connect"}
                  </button>
                </form>
              )}

              {method === "code" && (
                <form
                  className="portal-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (code.trim()) void signIn({ method: "code", code });
                  }}
                >
                  <label className="portal-label" htmlFor="portal-code">{config.codeHeading || "Access code"}</label>
                  <div className="portal-code-row">
                    <input
                      id="portal-code"
                      className="portal-input"
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      maxLength={40} placeholder={config.codePlaceholder || "Enter code"}
                      aria-label={labels.code}
                      inputMode="text"
                      autoCapitalize="characters"
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck={false}
                      aria-invalid={error?.method === "code"}
                      aria-describedby={error?.method === "code" ? "portal-error" : undefined}
                    />
                    <button
                      className="portal-button"
                      type="submit"
                      disabled={preview || busy !== null || !code.trim()}
                    >
                      {busy === "code" ? "Connecting…" : config.codeButton}
                    </button>
                  </div>
                  {config.codeHint && <p className="portal-small">{config.codeHint}</p>}
                </form>
              )}

              {method === "sms" && <TextSignIn countries={config.textCountries!} agreement={agreement} agreed={agreed} button={config.codeButton} busy={busy !== null} invalid={error?.method === "sms"} preview={preview}
                ask={askText} enter={(text) => void signIn({ method: "sms", code: text })} />}

              {error && <p id="portal-error" role="alert" className="portal-error">{t(error.text)}</p>}
            </>
          )}
          {config.showHelp !== false && (
            <button type="button" className="portal-help" onClick={() => setSheet("help")}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <circle cx="12" cy="12" r="9"/><path d="M9 10a3 3 0 1 1 4 2.8q-1 .4-1 2M12 16v1.5"/>
              </svg>
              {config.helpHeading || "Need help?"}
            </button>
          )}
        </div>
      </section>
      <dialog className="portal-sheet" ref={dialog} aria-labelledby="portal-sheet-title"
        onClose={() => setSheet(null)} onClick={e => { if (e.target === dialog.current) setSheet(null); }}>
        {sheet && <div className="portal-dialog">
          <div className="portal-dialog-head">
            <h2 id="portal-sheet-title" className="portal-dialog-title">{showTerms ? config.termsTitle || "Terms of use" : config.helpHeading || "Need help?"}</h2>
            <button type="button" className="portal-dialog-close" aria-label="Close" onClick={() => setSheet(null)}>×</button>
          </div>
          <div className="portal-dialog-body">{showTerms ? config.termsText : config.helpText}</div>
          {showTerms && <div className="portal-dialog-actions">
            <button type="button" className="portal-button" onClick={() => { setAgreed(true); setSheet(null); }}>{config.termsAccept || "I agree"}</button>
          </div>}
        </div>}
      </dialog>
    </main>
  );
}

function Offers({ heading, blocks, preview }: { heading?: string; blocks: Block[]; preview: boolean }) {
  return (
    <section className="portal-offers" aria-label={heading || "Offers"}>
      {heading && <h2 className="portal-extras-heading">{heading}</h2>}
      {blocks.map((b, i) => {
        const inside = <>
          {b.imageAssetId && <img src={`${API_BASE}/api/portal/assets/${b.imageAssetId}`} alt="" />}
          <span><strong>{b.title}</strong>{b.text && <span className="portal-muted">{b.text}</span>}</span>
        </>;
        return b.url ? <a key={i} className="portal-block" href={preview ? undefined : b.url}>{inside}</a> : <div key={i} className="portal-block">{inside}</div>;
      })}
    </section>
  );
}

function MethodIcon({ method }: { method: Method }) {
  if (method === "terms") return <WifiIcon />;
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {method === "room" ? <path d="M3 21h18M6 21V3h12v18M14 12h.5"/> : method === "sms" ? <path d="M4 4h16v12H10l-5 4v-4H4zM8 10h.5m3.5 0h.5m3.5 0h.5"/> :
        <path d="M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4zM15 5v2m0 4v2m0 4v2"/>}
    </svg>
  );
}

function DetailIcon({ clock = false }: { clock?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
      {clock ? <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></> :
        <path d="M3 18a10 10 0 1 1 18 0H3ZM12 14l5-5M6 13h.5M12 8v.5"/>}
    </svg>
  );
}
