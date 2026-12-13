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
  return <svg aria-hidden="true" className="tv-horizon" viewBox="0 0 480 400">
    <defs>
      <linearGradient id="twilight" x2="0" y2="1">
        <stop stopColor="#29243f"/><stop offset=".48" stopColor="#bb7480"/>
        <stop offset=".75" stopColor="#ffc492"/><stop offset="1" stopColor="#724562"/>
      </linearGradient>
      <clipPath id="window"><path d="M65 385V192a175 175 0 1 1 350 0v193Z"/></clipPath>
      <pattern id="windows" width="12" height="16" patternUnits="userSpaceOnUse">
        <path d="M3 4h4v7H3" fill="#ffca96" opacity=".75"/>
      </pattern>
    </defs>
    <g clipPath="url(#window)">
      <path fill="url(#twilight)" d="M0 0h480v400H0z"/>
      <circle cx="286" cy="186" r="64" fill="#ffe0af"/>
      <path fill="#864f68" d="M0 151l90 30 28-7 56 31 25-9 48 23 115-32 80 33v44H0"/>
      <path fill="#503451" d="M0 176l90 30 18-2 128 45 64-14 96-35 84 28v37H0"/>
      <path fill="#322942" d="M55 268v-65h30v-14h19v33h15v-64h35v-10h8v-35h2v35h10v10h10v65h28v10h16v35Z"/>
      <path fill="url(#windows)" d="M67 264v-49h26v40h29v-89h48v81h20v17Z"/>
      <path fill="#271f36" d="M265 276q78-13 146-65l31-4v88Z"/>
      <path fill="#262137" d="M0 268q90-17 157 6t260 60v80H0Z"/>
      <g stroke="#ffddbe" strokeLinecap="round" fill="none">
        <path d="M291 277h23m-60 5h43m-18 6h26m-60 5h33m-6 6h18m-75-27h50M116 104h37m-21 6h61m118 39h37m-11 6h76" />
        <path d="M205 62v12m-6-6h12m89 24v8m-4-4h8m-142-5v4m-2-2h4"/>
        {[0,1,2,3,4,5].map(i=><path key={i} opacity=".42" d={`M45 ${282+i*10}C160 ${270+i*7},172 ${368+i*14},420 ${350+i*9}`}/>)}
      </g>
    </g>
    <path d="M55 385V192a185 185 0 1 1 370 0v193M27 385h426" fill="none" stroke="#ffc496" strokeOpacity=".55"/>
  </svg>;
}
