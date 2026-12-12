import { useEffect, useState } from "react";
import type { GuestExperience } from "../types/guest";
import type { LandingPageData } from "../types/landing";
import type { TvHome } from "../types/tvHome";
import { fresh, unitMark, type LocalInfo } from "../types/localInfo";
import { themeVars, tileHref } from "../utils/theme";
import { NavIcon } from "../components/NavIcons";
import { mediaUrl } from "../utils/mediaUrl";

type Props = {
  home: TvHome;
  landing: LandingPageData;
  roomNumber: string;
  guestExperience: GuestExperience | null;
  tv: string | null;
  localInfo?: LocalInfo | null;
};

export function TvHomeView({ home, landing: data, roomNumber, guestExperience, tv, localInfo }: Props) {
  const [now, setNow] = useState(() => new Date());
  const { theme } = home;
  const [badVideo, setBadVideo] = useState<string | null>(null);
  const [badImage, setBadImage] = useState<string | null>(null);
  const video = theme.backgroundVideoId !== badVideo ? theme.backgroundVideoId : null;

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const imageUrl =
    theme.backgroundImageUrl?.trim() ||
    data.tvBackgroundImageUrl?.trim() ||
    data.backgroundImageUrl?.trim();
  const image = imageUrl !== badImage ? imageUrl : null;

  const dateStr = now.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  const timeStr = now.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });

  // No reading, no weather line: never show a made-up temperature to a guest.
  // A live reading wins; the typed line is the fallback.
  const label = data.weatherLabel?.trim() || "Outside";
  const info = fresh(localInfo ?? null, now.getTime());
  const live = info?.weather;
  const weatherLine = live
    ? `${label} ${live.now.temp}${unitMark(info!.units)}${live.now.text ? ` · ${live.now.text}` : ""}`
    : data.weatherDisplay?.trim()
      ? [label, data.weatherDisplay.trim()].join(" ")
      : "";

  const guestName = data.guestName?.trim();
  const headline =
    guestExperience?.personalizedWelcome ||
    (guestName ? `Welcome, ${guestName}` : data.hotelName);
  const menusTile = home.tiles.find((t) => t.type === "menus");
  const logo = theme.logoUrl?.trim() || data.logoUrl;
  const showBrand = logo || !home.showWelcome || headline.trim() !== data.hotelName.trim();
  const showCopy = home.showWelcome || menusTile || data.remoteHint?.trim();
  const showMedia = video || image;

  return (
    <div className="tv-shell" style={themeVars(theme)}>
      <header className="tv-topbar">
        <div className="tv-topbar-inner">
          {showBrand && <div className="tv-brand">
            {logo ? (
              <img src={logo} alt={data.hotelName} className="tv-logo" />
            ) : (
              <span className="tv-logo-text">{data.hotelName}</span>
            )}
          </div>}
          <nav className="tv-nav" aria-label="Main">
            <div className="tv-nav-scroll">
              {home.tiles.map((tile) => (
                <a
                  key={tile.id}
                  href={tileHref(tile, roomNumber, tv)}
                  className={tile.highlight ? "tv-nav-item tv-nav-item--active" : "tv-nav-item"}
                >
                  <NavIcon name={tile.icon} />
                  <span>{tile.label}</span>
                </a>
              ))}
            </div>
          </nav>
        </div>
      </header>

      {home.announcements.length > 0 && (
        <div className="tv-announcements" role="status">
          {home.announcements.map((a) => (
            <p key={a.id} className="tv-announcement" style={{ background: a.backgroundColor ?? undefined, color: a.textColor ?? undefined }}>
              <strong>{a.title}</strong> <span>{a.message}</span>
            </p>
          ))}
        </div>
      )}

      <main className={showMedia && showCopy ? "tv-stage tv-stage--split" : "tv-stage"}>
        {showCopy && (
          <div className="tv-welcome-block">
            {home.showWelcome && <h1 className="tv-headline">{headline}</h1>}
            {menusTile && (
              <div className="tv-cta-row">
                <a href={tileHref(menusTile, roomNumber, tv)} className="tv-cta">
                  Dining &amp; menus
                </a>
              </div>
            )}
            {data.remoteHint?.trim() && <p className="tv-hint">{data.remoteHint}</p>}
          </div>
        )}
        {/* Slides can have their own titles and captions. Never layer hotel UI over them. */}
        {showMedia && (
          <div className="tv-feature">
            {video ? (
              <video key={video} src={mediaUrl(video)} muted loop autoPlay playsInline
                aria-label="Hotel video" onError={() => setBadVideo(video)} />
            ) : image && (
              <img key={image} src={image} alt="" onError={() => setBadImage(image)} />
            )}
          </div>
        )}
      </main>

      <div className="tv-meta-bar">
        <div className="tv-meta-left">
          {home.showClock ? (
            <>
              <p className="tv-time">{timeStr}</p>
              <p className="tv-date">{dateStr}</p>
            </>
          ) : null}
        </div>
        <div className="tv-meta-center">
          {home.showWeather && weatherLine ? (
            <p className="tv-weather">{weatherLine}</p>
          ) : null}
        </div>
        <div className="tv-meta-right doorplate">
          <p className="doorplate-label">Room</p>
          <p className="doorplate-num">{roomNumber}</p>
        </div>
      </div>
    </div>
  );
}
