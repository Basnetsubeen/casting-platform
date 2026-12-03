import { useEffect, useState } from "react";
import type { GuestExperience } from "../types/guest";
import type { LandingPageData, TvNavItem } from "../types/landing";
import { NavIcon } from "../components/NavIcons";

const DEFAULT_NAV: TvNavItem[] = [
  { label: "Radio", icon: "radio" },
  { label: "TV", icon: "tv" },
  { label: "Cast", icon: "cast", highlight: true },
  { label: "Menus", icon: "menus", view: "menus" },
  { label: "Connect", icon: "link" },
  { label: "Concierge", icon: "concierge" },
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

  // No reading, no weather line: never show a made-up temperature to a guest.
  const weatherLine = data.weatherDisplay?.trim()
    ? [data.weatherLabel?.trim() || "Outside", data.weatherDisplay.trim()].join(" ")
    : "";

  const guestName = data.guestName?.trim();
  const headline =
    guestExperience?.personalizedWelcome ||
    (guestName ? `Welcome, ${guestName}` : data.hotelName);
  const menusHref = `?view=menus&room=${encodeURIComponent(roomNumber)}`;

  return (
    <div
      className="tv-shell"
      style={
        bg
          ? {
              backgroundImage: `linear-gradient(90deg, rgba(28,30,34,0.82) 0%, rgba(28,30,34,0.35) 60%, rgba(28,30,34,0.2) 100%), url(${bg})`,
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
          </nav>
        </div>
      </header>

      <div className="tv-welcome-block">
        <h1 className="tv-headline">{headline}</h1>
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
              <p className="tv-time">{timeStr}</p>
              <p className="tv-date">{dateStr}</p>
            </>
          ) : null}
        </div>
        <div className="tv-meta-center">
          {data.showTemperature !== false && weatherLine ? (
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
