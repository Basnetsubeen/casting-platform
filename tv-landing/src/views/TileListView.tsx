import type { ReactNode } from "react";
import type { HomeTile, PublicEvent, PublicMedia, PublicService, ThemeJson } from "../types/tvHome";
import { mediaUrl } from "../utils/mediaUrl";
import { themeVars } from "../utils/theme";

export type TileViewProps = { tile: HomeTile; theme: ThemeJson; roomNumber: string; tv: string | null };

const dayFmt = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" });
const timeFmt = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
// Newer ICU puts a narrow no-break space before AM/PM; use a plain space.
const when = (iso: string) => `${dayFmt.format(new Date(iso))} · ${timeFmt.format(new Date(iso))}`.replace(/ /g, " ");

export function TileFrame({ tile, theme, roomNumber, tv, children }: TileViewProps & { children: ReactNode }) {
  const back = `?view=tv&room=${encodeURIComponent(roomNumber)}${tv ? `&tv=${encodeURIComponent(tv)}` : ""}`;
  return (
    <div className="tv-sub" style={themeVars(theme) as React.CSSProperties}>
      <header className="tv-sub-head">
        <a href={back} className="tv-sub-back">← Back</a>
        <h1 className="tv-sub-title">{tile.label}</h1>
      </header>
      <main className="tv-sub-main">{children}</main>
    </div>
  );
}

// Focusable so a remote's arrow keys can scroll a long list.
const List = ({ label, children }: { label: string; children: ReactNode }) => (
  <ul className="tv-sub-list" tabIndex={0} aria-label={label}>{children}</ul>
);
const Empty = ({ text }: { text: string }) => <p className="tv-sub-empty">{text}</p>;

export function ServicesView(p: TileViewProps) {
  const items = p.tile.items as PublicService[];
  return (
    <TileFrame {...p}>
      {items.length === 0 ? <Empty text="No services listed right now." /> : <List label={p.tile.label}>
        {items.map((s) => (
          <li key={s.id} className="tv-sub-item">
            <h2>{s.name}</h2>
            {s.hours && <p className="tv-sub-meta">{s.hours}</p>}
            {s.phoneNumber && <p className="tv-sub-meta">{s.phoneNumber}</p>}
            {s.description && <p>{s.description}</p>}
          </li>
        ))}
      </List>}
    </TileFrame>
  );
}

export function EventsView(p: TileViewProps) {
  const now = Date.now();
  const items = (p.tile.items as PublicEvent[]).filter((e) => new Date(e.endTime ?? e.startTime).getTime() >= now);
  return (
    <TileFrame {...p}>
      {items.length === 0 ? <Empty text="Nothing scheduled right now." /> : <List label={p.tile.label}>
        {items.map((e) => (
          <li key={e.id} className="tv-sub-item">
            <h2>{e.title}</h2>
            <p className="tv-sub-meta">{when(e.startTime)}</p>
            {e.location && <p className="tv-sub-meta">{e.location}</p>}
          </li>
        ))}
      </List>}
    </TileFrame>
  );
}

export function GalleryView(p: TileViewProps) {
  const items = (p.tile.items as PublicMedia[]).filter((m) => m.type === "IMAGE");
  return (
    <TileFrame {...p}>
      {items.length === 0 ? <Empty text="No photos yet." /> : <div className="tv-sub-grid">
        {items.map((m) => <img key={m.id} src={mediaUrl(m.url)} alt={m.title} />)}
      </div>}
    </TileFrame>
  );
}

export function WifiView(p: TileViewProps) {
  const w = p.tile.wifi;
  return (
    <TileFrame {...p}>
      <div className="tv-sub-wifi">
        <p className="tv-sub-network">{w?.networkName}</p>
        {w?.note && <p>{w.note}</p>}
        <p>Open any web page to sign in.</p>
      </div>
    </TileFrame>
  );
}
