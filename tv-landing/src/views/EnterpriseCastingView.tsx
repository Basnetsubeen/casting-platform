import { useEffect, useRef, type CSSProperties } from "react";
import { isBack } from "../utils/mediaUrl";
import { QRCodeSVG } from "qrcode.react";
import type { LandingPageData } from "../types/landing";
import { RichDescription } from "../components/RichDescription";
import { CastBrandIcon } from "../components/NavIcons";

type Props = {
  homeHref?: string;
  data: LandingPageData;
  roomNumber: string;
  pairingUrl: string;
  pairingLoading: boolean;
  /** Shown when this room has an active guest name from check-in */
  guestBanner?: string | null;
};

export function EnterpriseCastingView({
  data,
  roomNumber,
  pairingUrl,
  pairingLoading,
  guestBanner,
  homeHref,
}: Props) {
  const home = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const move = (e: KeyboardEvent) => {
      if (!home.current || e.defaultPrevented) return;
      if (isBack(e.key) || e.key === "Back") home.current.click();
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight") home.current.focus();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", move);
    return () => window.removeEventListener("keydown", move);
  }, []);
  const hero =
    data.heroImageUrl?.trim() ||
    data.backgroundImageUrl?.trim() ||
    undefined;

  const sorted = [...data.instructions].sort(
    (a, b) => a.sortOrder - b.sortOrder,
  );

  const accent = data.primaryColor?.trim() || "#8a6a2f";

  return (
    <div
      className="ec-page"
      style={
        {
          "--ec-accent": accent,
          "--ec-accent-soft": `color-mix(in srgb, ${accent} 14%, #fffdf9)`,
        } as CSSProperties
      }
    >
      <div className="ec-root">
      {guestBanner ? (
        <div className="ec-guest-banner" role="status">
          {guestBanner}
        </div>
      ) : null}
      <header className="ec-welcome-line">
        <div>
          <div className="ec-kicker">
            <CastBrandIcon size={28} /> Guest casting guide
            {homeHref && <a ref={home} href={homeHref}>← TV home</a>}
          </div>
          <h1 className="ec-title">{data.welcomeTitle}</h1>
        </div>
        <div className="doorplate doorplate--light">
          <p className="doorplate-label">Room</p>
          <p className="doorplate-num">{roomNumber}</p>
        </div>
      </header>

      <section className={hero ? "ec-split" : "ec-split ec-split--solo"}>
        <div className="ec-brand-panel">
          {data.logoUrl ? (
            <img src={data.logoUrl} alt="" className="ec-logo-img" />
          ) : (
            <p className="ec-hotel-name">{data.hotelName}</p>
          )}
          {data.subtitle ? (
            <p className="ec-subtitle-quiet">{data.subtitle}</p>
          ) : null}
        </div>
        {hero ? (
          <div className="ec-hero-panel">
            <img src={hero} alt="" className="ec-hero-img" />
          </div>
        ) : null}
      </section>

      <section className="ec-steps-grid">
        <div className="ec-cards-row">
          {sorted.map((inst, idx) => (
            <article key={inst.id} className="ec-card">
              <span className="ec-card-num">{inst.stepNumber ?? idx + 1}</span>
              <h3 className="ec-card-head">{inst.title}</h3>
              <p className="ec-card-body">
                <RichDescription text={inst.description} />
              </p>
              {inst.iconType === "qr" ? (
                <div className="ec-qr-wrap">
                  {pairingLoading ? (
                    <span className="ec-muted">Loading code…</span>
                  ) : (
                    <>
                      <QRCodeSVG
                        value={pairingUrl}
                        size={256}
                        level="M"
                        className="ec-qr"
                      />
                      <p className="ec-room-badge">
                        Room <strong>{roomNumber}</strong>
                      </p>
                    </>
                  )}
                </div>
              ) : null}
              {inst.iconType === "cast" ? (
                <div className="ec-cast-row">
                  <CastBrandIcon size={40} />
                  <span className="ec-muted">Google Cast</span>
                </div>
              ) : null}
            </article>
          ))}
        </div>
        {data.remoteHint ? (
          <aside className="ec-remote-aside">
            <RichDescription text={data.remoteHint} />
          </aside>
        ) : null}
      </section>

      <footer className="ec-footer">
        <span className="ec-footer-inner">
          {data.footerCredit ?? "Powered by Hotel Cast"}
        </span>
      </footer>
      </div>
    </div>
  );
}
