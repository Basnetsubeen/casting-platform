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
  const video = home.landing?.art !== "skyline" && theme.backgroundVideoId !== badVideo ? theme.backgroundVideoId : null;

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const move = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const tiles = Array.from(document.querySelectorAll<HTMLAnchorElement>(".tv-shell .tv-nav-item"));
      if (!tiles.length) return;
      const current = tiles.findIndex(t => t === document.activeElement);
      const start = Math.max(0, tiles.findIndex(t => t.classList.contains("tv-nav-item--active")));
      const cta = document.querySelector<HTMLAnchorElement>(".tv-shell .tv-cta");
      if (event.key === "ArrowDown" && cta) cta.focus();
      else if (event.key === "ArrowUp") tiles[start].focus();
      else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        const delta = event.key === "ArrowLeft" ? -1 : 1;
        tiles[((current < 0 ? start : current) + delta + tiles.length) % tiles.length].focus();
      } else if (event.key === "Enter" && current < 0 && document.activeElement !== cta) tiles[start].click();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", move);
    return () => window.removeEventListener("keydown", move);
  }, []);

  const imageUrl =
    theme.backgroundImageUrl?.trim() ||
    data.tvBackgroundImageUrl?.trim() ||
    data.backgroundImageUrl?.trim();
  const image = home.landing?.art !== "skyline" && imageUrl !== badImage ? imageUrl : null;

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
  const headline = home.landing?.title ||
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
                  <NavIcon name={tile.type === "cast" ? "cast" : tile.icon} />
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

      <main className={showMedia && showCopy ? "tv-stage tv-stage--split" : !showMedia && showCopy ? "tv-stage tv-stage--vista" : "tv-stage"}>
        {showCopy && (
          <div className="tv-welcome-block">
            {home.showWelcome && <h1 className="tv-headline">{headline}</h1>}
            {home.landing?.subtitle && <p className="tv-hint">{home.landing.subtitle}</p>}
            {menusTile && (
              <div className="tv-cta-row">
                <a href={tileHref(menusTile, roomNumber, tv)} className="tv-cta">
                  Dining &amp; menus
                </a>
              </div>
            )}
            {!home.landing && data.remoteHint?.trim() && <p className="tv-hint">{data.remoteHint}</p>}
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
        {!showMedia && showCopy && <Horizon />}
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

// Original artwork for properties that haven't supplied a feature image or film.
function Horizon() {
  return (
    <svg aria-hidden="true" className="tv-horizon" viewBox="0 0 600 410">
      <defs>
        <linearGradient id="sky" x2="0" y2="1">
          <stop stopColor="#195161" />
          <stop offset=".64" stopColor="#7fb9b2" />
          <stop offset="1" stopColor="#f4dba4" />
        </linearGradient>
        <linearGradient id="water" x2="0" y2="1">
          <stop stopColor="#447f86" />
          <stop offset="1" stopColor="#092d40" />
        </linearGradient>
        <pattern id="windows" width="9" height="11" patternUnits="userSpaceOnUse">
          <path d="M2 0h3v5H2" fill="#ffe9ab" opacity=".64" />
        </pattern>
      </defs>
      <path fill="url(#sky)" d="M0 0h600v258H0z" />
      <circle cx="395" cy="171" r="61" fill="#fff4cc" />
      <path fill="#83a5a0" d="M0 149l109 25 39-12 118 50 66-10 74 19 134-63 60-5v110H0" />
      <path fill="#527e82" d="M0 201l159-16 196 53 84-12 69-33 25 6 67-28v98H0" />
      <path fill="#18465a" d="M0 244h32v-68h30v-22h16v39h21V91l26-9v95h19v-53h12v-9h9V68h2v47h9v9h12v90h19v-53h23v43h25v16h36v36H0" />
      <path fill="url(#windows)" d="M40 225v-42h15v32h50V100h14v124h34v-89h26v94h33v-59h10v65Z" />
      <path fill="#113445" d="M0 209l102 24 73-7 103 21 89 9 169-30 64-29v70H0" />
      <path fill="url(#water)" d="M0 256h600v154H0z" />
      <g stroke="#d5f3ed" fill="none" strokeLinecap="round">
        <path opacity=".55" d="M246 84h63m-34 6h72m126 38h80m-48 5h58M28 67h88" />
        <path d="M324 52q10 0 14 7 4-7 12-7m26 27q7 0 10 5 4-5 10-5" />
        {[0,1,2,3,4,5,6,7,8,9,10].map(i => (
          <path key={i} opacity={0.95-i*.075} stroke="#ffedbf" strokeWidth={2}
            d={`M${371+Math.sin(i*4)*19} ${261+i*6}h${52-i*3}m10 0h9m-128 3h22m-194 4h45`} />
        ))}
      </g>
      <path fill="#fff0cb" d="M212 310l36-64v64zm41-52 17 52h-17zM486 285l17-37v37z" />
      <path fill="#071e32" d="M203 314h75l-12 7h-54zm278-26h32l-6 4h-21zM0 337q99 14 166 44t194 29H0M600 318l-93 28-77 11-130 53h300" />
    </svg>
  );
}
