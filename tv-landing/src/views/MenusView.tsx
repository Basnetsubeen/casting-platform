import type { CSSProperties } from "react";
import type { LandingPageData } from "../types/landing";
import type { HomeTile, ThemeJson } from "../types/tvHome";
import { themeVars } from "../utils/theme";
import { imageSrc } from "../utils/mediaUrl";

type MenuItem = {
  id: string;
  name: string;
  description?: string | null;
  price?: string | null;
};

type HotelMenu = {
  id: string;
  name: string;
  description?: string | null;
  category: string;
  items: MenuItem[];
};

type Props = {
  landing: LandingPageData;
  roomNumber: string;
  tile: HomeTile;
  theme: ThemeJson;
  tv: string | null;
};

export function MenusView({ landing, roomNumber, tile, theme, tv }: Props) {
  const menus = tile.items as HotelMenu[];
  const homeHref = `?view=tv&room=${encodeURIComponent(roomNumber)}${tv ? `&tv=${encodeURIComponent(tv)}` : ""}`;
  const accent = landing.primaryColor?.trim() || "#8a6a2f";

  return (
    <div className="mv-page" style={{ "--ec-accent": accent, ...themeVars(theme) } as CSSProperties}>
      <header className="mv-header">
        <div className="mv-header-inner">
          <div className="mv-brand">
            {landing.logoUrl ? (
              <img src={imageSrc(landing.logoUrl)} alt="" className="mv-logo" />
            ) : (
              <span className="mv-hotel">{landing.hotelName}</span>
            )}
          </div>
          <a href={homeHref} className="mv-back">
            ← Home
          </a>
        </div>
      </header>

      <main className="mv-main">
        <div className="mv-hero-title">
          <h1 className="mv-h1">Dining &amp; menus</h1>
          <p className="mv-sub">Room {roomNumber}</p>
        </div>

        {menus.length === 0 ? (
          <div className="mv-empty">
            <p>Menus are not available right now. Please call the front desk.</p>
          </div>
        ) : (
          <div className="mv-sections">
            {menus.map((menu) => (
              <section key={menu.id} className="mv-section">
                <div className="mv-section-head">
                  <h2 className="mv-h2">{menu.name}</h2>
                  <span className="mv-cat">{menu.category}</span>
                  {menu.description ? (
                    <p className="mv-desc">{menu.description}</p>
                  ) : null}
                </div>
                <div className="mv-grid">
                  {menu.items?.map((item) => (
                    <article key={item.id} className="mv-card">
                      <div className="mv-card-top">
                        <h3 className="mv-dish">{item.name}</h3>
                        {item.price ? (
                          <span className="mv-price">{item.price}</span>
                        ) : null}
                      </div>
                      {item.description ? (
                        <p className="mv-dish-desc">{item.description}</p>
                      ) : null}
                    </article>
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </main>

      <footer className="mv-footer">
        <span>{landing.footerCredit ?? "Powered by Hotel Cast"}</span>
      </footer>
    </div>
  );
}
