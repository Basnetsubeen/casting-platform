import type { CSSProperties } from "react";
import { QRCodeSVG } from "qrcode.react";
import type { LandingPageData } from "../types/landing";
import { RichDescription } from "../components/RichDescription";
import { CastBrandIcon } from "../components/NavIcons";

type Props = {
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
}: Props) {
  const hero =
    data.heroImageUrl?.trim() ||
    data.backgroundImageUrl?.trim() ||
    undefined;

  const sorted = [...data.instructions].sort(
    (a, b) => a.sortOrder - b.sortOrder,
  );

  const accent = data.primaryColor?.trim() || "#4f46e5";
  const accent2 = data.secondaryColor?.trim() || "#7c3aed";

  return (
    <div
      className="ec-page"
      style={
        {
          "--ec-accent": accent,
          "--ec-accent-soft": accent,
          "--ec-accent-2": accent2,
        } as CSSProperties
      }
    >
      <div className="ec-noise" aria-hidden />
      <div className="ec-root">
      {guestBanner ? (
        <div className="ec-guest-banner" role="status">
          {guestBanner}
        </div>
      ) : null}
      <header className="ec-welcome-line">
        <p className="ec-kicker">Guest casting guide</p>
        <h1 className="ec-title">{data.welcomeTitle}</h1>
        <div className="ec-title-rule" aria-hidden />
      </header>

      <section className="ec-split">
        <div className="ec-brand-panel">
          {data.logoUrl ? (
            <img src={data.logoUrl} alt="" className="ec-logo-img" />
          ) : (
            <div className="ec-logo-placeholder">
              <span className="ec-logo-ph-inner">{data.hotelName}</span>
            </div>
          )}
          {data.subtitle ? (
            <p className="ec-subtitle-quiet">{data.subtitle}</p>
          ) : null}
        </div>
        <div className="ec-hero-panel">
          {hero ? (
            <img src={hero} alt="" className="ec-hero-img" />
          ) : (
            <div className="ec-hero-fallback" aria-hidden />
          )}
        </div>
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
                        size={112}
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
