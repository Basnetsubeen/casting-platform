import { canChoose, easy, setEasy, t, tag } from "../i18n";
import {useBannerReceipts} from "../guest/useBannerReceipts";
import {getToken} from "../guest/roomTv";
import {API_BASE} from "../utils/apiBase";
import { mediaProgress } from "../utils/mediaProgress";
import { useEffect, useRef, useState } from "react";
import type { GuestExperience } from "../types/guest";
import type { LandingPageData } from "../types/landing";
import { useLandingReceipt } from "../guest/useLandingReceipt";
import type { TvHome } from "../types/tvHome";
import { fresh, unitMark, type LocalInfo } from "../types/localInfo";
import { themeVars, tileHref } from "../utils/theme";
import { NavIcon } from "../components/NavIcons";
import { OnAir } from "./OnAir";
import { Horizon } from "./Horizon";
import { LanguageButton } from "./LanguageButton";
import { useTvShowcase } from "./useTvShowcase";
import "./tvScene.css";
import { imageSrc, mediaUrl } from "../utils/mediaUrl";

function recordSelection(feature:string, campaign?:string){
  try {
    if(new URLSearchParams(location.search).get("preview")==="1")return;
    const token=getToken();
    if(!token)return;
    void fetch(API_BASE+"/api/tv/launch",{method:"POST",keepalive:true,redirect:"error",
      headers:{"X-Room-Tv":token,"Content-Type":"application/json"},body:JSON.stringify({feature,campaign})}).catch(()=>{});
  } catch { /* Navigation still works if storage or reporting is unavailable. */ }
}
type Props = {
  home: TvHome;
  previewHour?: number;
  landing: LandingPageData;
  roomNumber: string;
  guestExperience: GuestExperience | null;
  tv: string | null;
  localInfo?: LocalInfo | null;
};

export function TvHomeView({
  home,
  landing: data,
  roomNumber,
  guestExperience,
  tv,
  localInfo,
  previewHour,
}: Props) {
  const [now, setNow] = useState(() => new Date());
  const { theme } = home;
  const [badVideo, setBadVideo] = useState<string | null>(null);
  const [badImage, setBadImage] = useState<string | null>(null);
  const video =
    home.landing?.art !== "skyline" && theme.backgroundVideoId !== badVideo ? theme.backgroundVideoId : null;

  // Keep the local scene while a poster or film is down. Retry on a
  // restored connection or at most once per minute for unattended displays.
  useEffect(() => {
    if (!badImage && !badVideo) return;
    const retry = () => { setBadImage(null); setBadVideo(null); };
    const timer = window.setTimeout(retry, 60_000);
    window.addEventListener("online", retry);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", retry);
    };
  }, [badImage, badVideo]);

  const [selected, select] = useState("");
  const current =
    home.tiles.find((x) => x.id === selected) ?? home.tiles.find((x) => x.highlight) ?? home.tiles[0];
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 10000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const move = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const row = (name: string) => Array.from(document.querySelectorAll<HTMLElement>(".tv-shell " + name));
      const tiles = row(".tv-nav-item");
      const actions = row(".vista-tune").concat(row(".tv-cta"), row("a.tv-announcement").reverse());
      const tile = tiles.find((t) => t.classList.contains("tv-nav-item--active"));
      const onAction = actions.includes(document.activeElement as HTMLElement);
      const items = onAction || !tiles.length ? actions : tiles;
      if (!items.length) return;
      const index = items.indexOf(document.activeElement as HTMLElement);
      if (event.key === "ArrowUp" && actions.length) actions[onAction ? Math.min(index + 1, actions.length - 1) : 0].focus();
      else if (event.key === "ArrowDown" && tile) tile.focus();
      else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        const delta = event.key === "ArrowLeft" ? -1 : 1;
        const start = index >= 0 ? index : tile ? tiles.indexOf(tile) : 0;
        items[(start + delta + items.length) % items.length].focus();
      } else if (["Enter", "Select", "OK"].includes(event.key)) {
        if (!event.repeat) (items[index] ?? tile ?? items[0]).click();
      } else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", move);
    return () => window.removeEventListener("keydown", move);
  }, []);

  const imageUrl = imageSrc(
    theme.backgroundImageUrl?.trim() || data.tvBackgroundImageUrl?.trim() || data.backgroundImageUrl?.trim());
  const image = home.landing?.art !== "skyline" && imageUrl !== badImage ? imageUrl : null;

  const clock = new Date(now);
  if (previewHour != null) clock.setHours(previewHour, 0);
  const hour = clock.getHours();
  const scheduled = hour >= (theme.dayStart ?? 6) && hour < (theme.duskStart ?? 18) ? "day" : "dusk";
  const scene = !theme.scene || theme.scene === "auto" ? scheduled : theme.scene;
  const greeting = t(hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening");
  const dateStr = clock.toLocaleDateString(tag() ?? "en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
  });
  const timeStr = clock.toLocaleTimeString(tag() ?? "en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: tag() ? undefined : true,
  });

  // No reading, no weather line: never show a made-up temperature to a guest.
  // A live reading wins; the typed line is the fallback.
  const label = data.weatherLabel?.trim() || t("Outside");
  const info = fresh(localInfo ?? null, now.getTime());
  const live = info?.weather;
  const weatherLine = live
    ? `${label} ${live.now.temp}${unitMark(info!.units)}${live.now.text ? ` · ${t(live.now.text)}` : ""}`
    : data.weatherDisplay?.trim()
      ? [label, data.weatherDisplay.trim()].join(" ")
      : "";

  const guestName = guestExperience?.guestDisplayName?.trim();
  const headline =
    home.landing?.title ||
    guestExperience?.personalizedWelcome ||
    (guestName ? t("Welcome, {name}", { name: guestName }) : data.hotelName || t("Welcome"));
  const menusTile = home.tiles.find((t) => t.type === "menus");
  const logo = imageSrc(theme.logoUrl?.trim() || data.logoUrl);
  const showBrand = logo || !home.showWelcome || headline.trim() !== data.hotelName?.trim();
  const bannerRef = useBannerReceipts(home.announcements,previewHour!=null);
  // An offer that runs all day must not keep the idle film or clock from coming on.
  const alerted = home.announcements.some((a) => /^(high|urgent)$/i.test(a.priority));
  const media = video ? "film:" + video : image ? "photo:" + image : null;
  const source = theme.idleClock || !media ? (home.showClock ? "clock" : null) : media;
  const show = useTvShowcase(media, source, theme.idleSeconds ?? 0, theme.motion !== false, alerted);
  const delivery = useLandingReceipt(home.delivery, previewHour != null || show.active);
  const film = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const node = film.current;
    if (!node || !video || !show.active || show.clock) return;
    const check = mediaProgress(node, () => false);
    const timer = window.setInterval(() => {
      if (check() === "stalled") setBadVideo(video);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [video, show.active, show.clock]);

  const showCopy =
    home.showWelcome || menusTile || canChoose() || data.remoteHint?.trim() || video || home.landing?.subtitle;
  const showPoster = image && !video;
  const long = headline.length > 28;
  const skyline = home.landing?.art === "skyline";
  const branded = !!home.landing || scene === "plain";
  const wideLabels = home.tiles.length > 8 || home.tiles.some((tile) => t(tile.label).length > 18);

  return (
    <div
      ref={delivery}
      className="tv-shell panorama"
      style={{ ...themeVars(theme), "--focus-ink": focusInk(theme.colors.primary) } as React.CSSProperties}
      data-scene={skyline ? "skyline" : scene}
      data-branded={branded}
      data-motion={show.animate}
      data-idle={show.active}
    >
      <div aria-hidden className="panorama-sky">
        {skyline ? <Horizon /> : <div key={scene} className={"scene-" + scene} />}
      </div>
      <header className="vista-header">
        <div className="vista-brand">
          {logo ? <img src={logo} alt={data.hotelName} className="tv-logo" /> : <Sunrise />}
          {showBrand && !logo && <span>{data.hotelName}</span>}
          <div className="vista-room">
            {t("Room")} <b>{roomNumber}</b>
          </div>
        </div>
        <div className="vista-local">
          {home.showWeather && weatherLine && (
            <p className="tv-weather">
              <NavIcon name="weather" />
              <span>{weatherLine}</span>
            </p>
          )}
          {home.showClock && (
            <div className="vista-clock">
              <p className="tv-time">{timeStr}</p>
              <p className="tv-date">{dateStr}</p>
            </div>
          )}
        </div>
      </header>

      {home.announcements.length > 0 && (
        <div ref={bannerRef} className="tv-announcements" role="status">
          {home.announcements.map((a) => {
            const opens = a.tile ? home.tiles.find((t) => t.type === a.tile) : undefined;
            const image = imageSrc(a.imageUrl);
            const look = { className: "tv-announcement", "data-priority": a.priority.toLowerCase(), style: { background: a.backgroundColor ?? undefined, color: a.textColor ?? undefined } };
            const words = <>{image && <img src={image} alt="" onError={(e) => { e.currentTarget.hidden = true; }} />}<span><strong>{a.title}</strong> <span>{a.message}</span></span></>;
            return opens
              ? <a key={a.id} {...look} href={tileHref(opens, roomNumber, tv)} onClick={() => recordSelection(opens.type, a.id)}>{words}<b>{t(opens.label)}</b></a>
              : <p key={a.id} {...look}>{words}</p>;
          })}
        </div>
      )}

      <main className={showPoster && showCopy ? "tv-stage tv-stage--split" : "tv-stage"}>
        {showCopy && (
          <div className="tv-welcome-block">
            {home.showWelcome && (
              <>
                <div className="vista-eyebrow">{greeting}</div>
                <h1 className="tv-headline" data-long={long} data-extended={headline.length > 45}>
                  {headline}
                </h1>
              </>
            )}
            {(home.landing?.subtitle || (!home.landing && data.remoteHint?.trim())) && (
              <p className="tv-hint">{home.landing?.subtitle ?? data.remoteHint}</p>
            )}
            {(menusTile || canChoose() || (!alerted && (video || image))) && (
              <div className="vista-actions">
                {!alerted && (video || image) && (
                  <button type="button" className="tv-cta" onClick={() => show.start(media)}>
                    <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden>
                      <circle cx="16" cy="16" r="15" stroke="currentColor" />
                      {video ? (
                        <path d="M13 10v12l10-6Z" fill="currentColor" />
                      ) : (
                        <path d="M10 14v-4h4m4 0h4v4m0 4v4h-4m-4 0h-4v-4" stroke="currentColor" />
                      )}
                    </svg>
                    {video ? t("Watch hotel film") : t("View full screen")}
                  </button>
                )}
                {menusTile && (
                  <a onClick={()=>recordSelection("menus")} href={tileHref(menusTile, roomNumber, tv)} className="tv-cta">
                    <NavIcon name="menus" /> {t("Dining & menus")}
                  </a>
                )}
                {canChoose() && <LanguageButton />}
                {canChoose() && <button type="button" className="tv-cta" onClick={() => setEasy(!easy())}>
                  <span aria-hidden style={{ fontFamily: "var(--ec-headline)" }}>Aa</span> {t(easy() ? "Normal text" : "Larger text")}
                </button>}
              </div>
            )}
          </div>
        )}
        {showPoster && (
          <div className="tv-feature">
            <img key={image} src={image} alt="" onError={() => setBadImage(image)} />
          </div>
        )}
      </main>
      {current && (
        <nav className="tv-nav" aria-label="Main">
          <div className="vista-guide">
            <span key={current.type}>
              {current.type === "iptv" && home.liveTv !== "off" && !show.active &&
                new URLSearchParams(window.location.search).get("preview") !== "1"
                ? <OnAir href={tileHref(current, roomNumber, tv)} room={roomNumber} hls={home.liveTv === "appliance-hls"} now={now.getTime()} fallback={t(descriptions.iptv)} />
                : t(descriptions[current.type])}
            </span>
            <span aria-hidden="true">
              <b>‹</b> <b>›</b> {t("Browse")} <b>OK</b> {t("Select")}
            </span>
          </div>
          <div className="tv-nav-scroll" data-dense={wideLabels}>
            {home.tiles.map((tile, i) => (
              <a
                key={tile.id}
                href={tileHref(tile, roomNumber, tv)}
                className={current.id === tile.id ? "tv-nav-item tv-nav-item--active" : "tv-nav-item"}
                style={{ animationDelay: i * 45 + "ms" }}
                onClick={()=>recordSelection(tile.type)}
                onFocus={() => select(tile.id)}
                onMouseEnter={() => {
                  if (!document.activeElement?.closest(".tv-shell")) select(tile.id);
                }}
              >
                <NavIcon
                  name={
                    tile.type === "cast"
                      ? "cast"
                      : legacyIcons[tile.type] === tile.icon
                        ? tile.type
                        : tile.icon
                  }
                />
                <span>{t(tile.label)}</span>
              </a>
            ))}
          </div>
        </nav>
      )}
      {show.active && (
        <button
          autoFocus
          type="button"
          className="vista-idle"
          data-clock={show.clock}
          aria-label={t("Return to TV home")}
          onClick={show.stop}
        >
          {show.clock ? (
            <span>
              <time>{timeStr}</time>
              {dateStr}
              <small>{t("Press any key to return")}</small>
            </span>
          ) : video ? (
            <video
              ref={film}
              key={video}
              src={mediaUrl(video)}
              muted
              loop
              autoPlay
              playsInline
              aria-label={t("Hotel video")}
              onError={() => setBadVideo(video)}
            />
          ) : image ? (
            <img src={image} alt="" onError={() => setBadImage(image)} />
          ) : null}
        </button>
      )}
    </div>
  );
}

// Choose a contrasting label for an arbitrary published primary colour.
function focusInk(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.179 ? "#000" : "#fff";
}

const legacyIcons: Record<string, string> = {
  videos: "tv",
  music: "radio",
  wifi: "link",
  services: "concierge",
  documents: "page",
};
const descriptions = {
  cast: "Cast from your phone or laptop",
  wifi: "Join the guest Wi-Fi",
  services: "Find hotel services and opening hours",
  menus: "Explore dining and drinks",
  events: "See what’s on during your stay",
  weather: "Check the forecast and flight times",
  videos: "Browse the video library",
  music: "Listen to hotel playlists",
  documents: "Read guest information",
  page: "Discover more about your stay",
  gallery: "Explore the photo gallery",
  iptv: "Browse TV and radio channels",
  "guest-services": "Requests, wake-up call and feedback",
  films: "Rent a film for tonight",
  phone: "Call from your own phone",
};

function Sunrise() {
  return (
    <svg
      className="vista-mark"
      viewBox="0 0 60 48"
      aria-hidden
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
    >
      <path d="M16 30a14 14 0 0 1 28 0M3 30h54M10 36h40M21 42h18" />
      <g>
        {Array.from({ length: 11 }, (_, i) => (
          <path key={i} transform={"rotate(" + (i - 5) * 15 + " 30 30)"} d={i % 2 ? "M30 4v7" : "M30 8v3"} />
        ))}
      </g>
    </svg>
  );
}
