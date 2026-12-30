import { t, tag } from "../i18n";
import type { ReactNode } from "react";
import type { PublicEvent, PublicMedia, PublicService } from "../types/tvHome";
import { mediaUrl } from "../utils/mediaUrl";
import { TileFrame, type TileViewProps } from "../components/TileFrame";

// Newer ICU puts a narrow no-break space before AM/PM; use a plain space.
const when = (iso: string) => `${new Date(iso).toLocaleDateString(tag() ?? "en-US", { weekday: "short", month: "short", day: "numeric" })} · ${new Date(iso).toLocaleTimeString(tag() ?? "en-US", { hour: "numeric", minute: "2-digit" })}`.replace(/ /g, " ");

// Focusable so a remote's arrow keys can scroll a long list.
const List = ({ label, children }: { label: string; children: ReactNode }) => (
  <ul className="tv-sub-list" tabIndex={0} aria-label={label}>{children}</ul>
);
const Empty = ({ text }: { text: string }) => <p className="tv-sub-empty">{t(text)}</p>;

export function ServicesView(p: TileViewProps) {
  const items = p.tile.items as PublicService[];
  return (
    <TileFrame {...p}>
      {items.length === 0 ? <Empty text={t("No services listed right now.")} /> : <List label={p.tile.label}>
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
      {items.length === 0 ? <Empty text={t("Nothing scheduled right now.")} /> : <List label={p.tile.label}>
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
      {items.length === 0 ? <Empty text={t("No photos yet.")} /> : <div className="tv-sub-grid">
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
        <p>{t("Open any web page to sign in.")}</p>
      </div>
    </TileFrame>
  );
}
