import { t } from "../i18n";
import type { ReactNode } from "react";
import type { HomeTile, ThemeJson } from "../types/tvHome";
import { themeVars } from "../utils/theme";

export type TileViewProps = { tile: HomeTile; theme: ThemeJson; roomNumber: string; tv: string | null };

export function TileFrame({ tile, theme, roomNumber, tv, children }: TileViewProps & { children: ReactNode }) {
  const back = `?view=tv&room=${encodeURIComponent(roomNumber)}${tv ? `&tv=${encodeURIComponent(tv)}` : ""}`;
  return (
    <div className="tv-sub" style={themeVars(theme) as React.CSSProperties}>
      <header className="tv-sub-head">
        <a href={back} className="tv-sub-back">← {t("Back")}</a>
        <h1 className="tv-sub-title">{t(tile.label)}</h1>
      </header>
      <main className="tv-sub-main">{children}</main>
    </div>
  );
}
