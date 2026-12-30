import { t } from "../i18n";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { imageSrc, isBack } from "../utils/mediaUrl";
import { QRCodeSVG } from "qrcode.react";
import type { LandingPageData } from "../types/landing";
import { RichDescription } from "../components/RichDescription";
import { CastBrandIcon } from "../components/NavIcons";
import { CastReel } from "./CastReel";
import "./casting.css";

type Props = {
  homeHref?: string;
  data: LandingPageData;
  roomNumber: string;
  pairingUrl: string;
  pairingCode?: string | null;
  preview?: boolean;
  pairingLoading: boolean;
  expiresAt?: string;
  pairingFailed?: boolean;
  guestBanner?: string | null;
};

const STEP_MS = 8000;

export function EnterpriseCastingView({
  homeHref,
  data,
  roomNumber,
  pairingUrl,
  pairingCode,
  preview,
  pairingLoading,
  expiresAt,
  pairingFailed,
  guestBanner,
}: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const [paused, pause] = useState(false);
  const [large, expand] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [reduced, reduce] = useState(() => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  const sorted = [...data.instructions].sort((a, b) => a.sortOrder - b.sortOrder);
  const count = sorted.length;
  const current = Math.min(index, count - 1);
  const hasQr = sorted.some((step) => step.iconType === "qr");
  const expiry = Date.parse(expiresAt ?? "");
  const seconds = Math.ceil((expiry - Math.max(now, Date.now())) / 1000);
  const valid = !preview && hasQr && !pairingLoading && !pairingFailed && pairingUrl && seconds > 0;
  const zoomed = !!valid && large;
  const hero = imageSrc(data.heroImageUrl?.trim() || data.backgroundImageUrl?.trim());
  const program = data.castProgram;
  const cinema = program?.format === "cinema" && program.slides.length > 0;
  const reel = program?.slides.length ? (
    <CastReel
      key={JSON.stringify(program)}
      program={program}
      paused={paused || zoomed}
      reduced={reduced}
      fallback={cinema ? undefined : hero}
    />
  ) : null;
  const auto = count > 1 && !paused && !reduced && !zoomed;
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const sync = () => reduce(!!query?.matches);
    query?.addEventListener?.("change", sync);
    return () => query?.removeEventListener?.("change", sync);
  }, []);
  useEffect(() => {
    if (!hasQr || preview) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [hasQr, expiry, preview]);
  useEffect(() => {
    if (!valid) expand(false);
  }, [valid]);
  useEffect(() => {
    if (!auto) return;
    const timer = setInterval(() => {
      if (!document.hidden) setIndex((i) => (i + 1) % count);
    }, STEP_MS);
    return () => clearInterval(timer);
  }, [count, auto]);
  useEffect(() => {
    const move = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const buttons = Array.from(
        root.current?.querySelectorAll<HTMLElement>("a,button:not(:disabled)") ?? [],
      );
      const at = buttons.indexOf(document.activeElement as HTMLElement);
      if (isBack(e.key) || e.key === "Back") {
        if (zoomed) expand(false);
        else root.current?.querySelector("a")?.click();
      } else if (["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key)) {
        if (!zoomed && buttons.length) {
          const dir = ["ArrowRight", "ArrowDown"].includes(e.key) ? 1 : -1;
          const el =
            buttons[
              at < 0 ? (dir > 0 ? 0 : buttons.length - 1) : (at + dir + buttons.length) % buttons.length
            ];
          el.focus();
        }
      } else if (["Select", "OK", "Enter"].includes(e.key)) {
        if (!e.repeat) {
          if (zoomed) expand(false);
          else if (at >= 0) buttons[at].click();
          else if (valid) expand(true);
          else buttons[0]?.focus();
        }
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", move);
    return () => window.removeEventListener("keydown", move);
  }, [zoomed, valid]);
  return (
    <div
      ref={root}
      className="cast-sheet"
      data-zoom={zoomed}
      data-motion={!paused && !reduced}
      style={
        { "--cast-brand": data.primaryColor || "#bc4224", "--step-time": STEP_MS + "ms" } as CSSProperties
      }
    >
      <main>
        <header>
          {homeHref ? <a href={homeHref}>‹ &nbsp; {t("TV home")}</a> : preview && <span>Draft preview</span>}
          {data.logoUrl ? <img src={imageSrc(data.logoUrl)} alt={data.hotelName} /> : <strong>{data.hotelName}</strong>}
        </header>
        <div className="cast-copy">
          <div className="cast-intro">
            {[guestBanner || data.welcomeTitle, data.subtitle].filter(Boolean).join("  /  ")}
          </div>
          <h1>
            {program?.heading || t("Cast to this TV")}
            <CastBrandIcon />
          </h1>
          {!cinema && (reel ?? (hero && <img className="cast-photo" src={hero} alt="" />))}
          <div className="cast-list">
            {sorted.map((step, i) => (
              <button
                key={step.id}
                aria-current={i === current ? "step" : undefined}
                onClick={() => {
                  setIndex(i);
                  pause(true);
                }}
                onFocus={() => {
                  setIndex(i);
                  pause(true);
                }}
              >
                <b>{String(step.stepNumber ?? i + 1).padStart(2, "0")}</b>
                <span>
                  <strong>
                    {step.title} {step.iconType === "cast" && <CastBrandIcon size={21} />}
                  </strong>
                  <span>
                    <RichDescription text={step.description} />
                  </span>
                </span>
                {i === current && auto && <i key={i} aria-hidden />}
              </button>
            ))}
          </div>
          {data.remoteHint && (
            <p>
              <RichDescription text={data.remoteHint} />
            </p>
          )}
        </div>
        <footer>
          {(count > 1 || !!reel) && !reduced && (
            <button onClick={() => pause(!paused)}>{paused ? "▶  " + t("Resume guide") : "Ⅱ  " + t("Pause guide")}</button>
          )}
          <span>{data.footerCredit ?? "Hotel Cast"}</span>
        </footer>
      </main>
      <aside>
        {cinema && reel}
        <svg aria-hidden="true" className="cast-ripple" viewBox="-300 -300 600 600">
          {Array.from({ length: 22 }, (_, i) => (
            <circle key={i} cx={i * 1.7} cy={-i * 2.5} r={149 + i * 13} />
          ))}
          <g>
            <circle cx="212" cy="0" r="5" />
            <circle cx="-241" cy="0" r="8" />
          </g>
        </svg>
        <div className="cast-room">
          {t("Room")} <b>{roomNumber}</b>
        </div>
        {valid ? (
          <button
            className="cast-square"
            onClick={() => expand(!zoomed)}
            aria-expanded={zoomed}
            aria-label={zoomed ? t("Close enlarged code") : t("Enlarge pairing code")}
          >
            <QRCodeSVG value={pairingUrl} size={360} includeMargin level="M" fgColor="#171a21" />
          </button>
        ) : (
          <div className="cast-placeholder" role="status">
            <CastBrandIcon size={60} />
            {hasQr
              ? preview
                ? "Room code hidden in preview"
                : pairingFailed
                  ? t("Reconnecting…")
                  : pairingLoading
                    ? t("Getting room code…")
                    : t("Refreshing room code…")
              : t("Follow the guide")}
          </div>
        )}
        {valid && (
          <div className="cast-scan">
            <strong>{zoomed ? t("Press OK to return") : t("Scan with your phone")}</strong>
            {!zoomed && pairingCode && /^\d{4}$/.test(pairingCode) && (
              <div className="cast-manual">
                {t("Pairing code")} <b>{pairingCode}</b>
              </div>
            )}
            <span>
              {!zoomed && t("OK to enlarge") + "  ·  "}{t("New code in {time}", { time: Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") })}
            </span>
          </div>
        )}
      </aside>
    </div>
  );
}
