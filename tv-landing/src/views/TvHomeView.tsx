import { useEffect, useState } from "react";
import type { GuestExperience } from "../types/guest";
import type { LandingPageData, TvNavItem } from "../types/landing";
import { NavIcon } from "../components/NavIcons";

const DEFAULT_NAV: TvNavItem[] = [
  { label: "RADIO", icon: "radio" },
  { label: "TV", icon: "tv" },
  { label: "CAST", icon: "cast", highlight: true },
  { label: "MENUS", icon: "menus", view: "menus" },
  { label: "CONNECT", icon: "link" },
  { label: "ONLINE CONCIERGE", icon: "concierge" },
];

type Props = {
  data: LandingPageData;
  roomNumber: string;
  guestExperience: GuestExperience | null;
};

export function TvHomeView({ data, roomNumber, guestExperience }: Props) {
  const [now, setNow] = useState(() => new Date());
  const navItems =
    Array.isArray(data.tvNavItems) && data.tvNavItems.length > 0
      ? (data.tvNavItems as TvNavItem[])
      : DEFAULT_NAV;

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const bg =
    data.tvBackgroundImageUrl?.trim() ||
    data.backgroundImageUrl?.trim() ||
    undefined;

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

  const weatherLine = [
    data.weatherLabel ?? "Local Temperature",
    data.weatherDisplay ?? "18°C",
  ]
    .filter(Boolean)
    .join(" ");

  const guestLine = data.guestName?.trim() || "Guest";
  const menusHref = `?view=menus&room=${encodeURIComponent(roomNumber)}`;

  return (
    <div
      className="tv-shell"
      style={
        bg
          ? {
              backgroundImage: `linear-gradient(180deg, rgba(8,12,28,0.55) 0%, rgba(8,12,28,0.35) 35%, rgba(8,12,28,0.75) 100%), url(${bg})`,
            }
          : undefined
      }
    >
      <header className="tv-topbar">
        <div className="tv-topbar-inner">
          <div className="tv-brand">
            {data.logoUrl ? (
              <img src={data.logoUrl} alt="" className="tv-logo" />
            ) : (
              <span className="tv-logo-text">{data.hotelName}</span>
            )}
          </div>
          <nav className="tv-nav" aria-label="Main">
            <button type="button" className="tv-nav-arrow" aria-hidden>
              ‹
            </button>
            <div className="tv-nav-scroll">
              {navItems.map((item) => {
                const href = item.view
                  ? `?view=${encodeURIComponent(item.view)}&room=${encodeURIComponent(roomNumber)}`
                  : undefined;
                const cls =
                  item.highlight && !item.view
                    ? "tv-nav-item tv-nav-item--active"
                    : "tv-nav-item";
                const inner = (
                  <>
                    <NavIcon name={item.icon} />
                    <span>{item.label}</span>
                  </>
                );
                return href ? (
                  <a key={item.label} href={href} className={cls}>
                    {inner}
                  </a>
                ) : (
                  <button type="button" key={item.label} className={cls}>
                    {inner}
                  </button>
                );
              })}
            </div>
            <button type="button" className="tv-nav-arrow" aria-hidden>
              ›
            </button>
          </nav>
        </div>
      </header>

      <div className="tv-welcome-block">
        {guestExperience?.personalizedWelcome ? (
          <p className="tv-guest-personalized">
            {guestExperience.personalizedWelcome}
          </p>
        ) : (
          <>
            <p className="tv-welcome-label">WELCOME</p>
            <p className="tv-guest-name">{guestLine}</p>
          </>
        )}
        <div className="tv-cta-row">
          <a href={menusHref} className="tv-cta">
            Dining &amp; menus
          </a>
        </div>
      </div>

      <div className="tv-meta-bar">
        <div className="tv-meta-left">
          {data.showDateTime ? (
            <>
              <p className="tv-date">{dateStr.toUpperCase()}</p>
              <p className="tv-time">{timeStr}</p>
            </>
          ) : null}
        </div>
        <div className="tv-meta-center">
          {data.showTemperature !== false && weatherLine ? (
            <p className="tv-weather">{weatherLine}</p>
          ) : null}
        </div>
        <div className="tv-meta-right">
          <p className="tv-room-label">ROOM</p>
          <p className="tv-room-num">{roomNumber}</p>
        </div>
      </div>
    </div>
  );
}
