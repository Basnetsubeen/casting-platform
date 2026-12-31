import type { ClassJson, ThemeJson, TileType } from "./schema.js";
import type { ClassRow, Content, PublicAnnouncement, RoomAssign, ThemeRow } from "./store.js";

/** A class is live only when it and its published theme both have a published value. */
export function resolveClass(input: { classes: ClassRow[]; themes: Pick<ThemeRow, "id" | "published">[]; rooms: RoomAssign[]; overrides: { deviceId: string; tvClassId: string }[]; room?: string; tv?: string }): ClassRow | null {
  const ok = (c: ClassRow) => !!c.published && !!input.themes.find((t) => t.id === c.published!.themeId)?.published;
  const live = (id: string | null | undefined) => (id ? input.classes.find((c) => c.id === id && ok(c)) ?? null : null);
  return (
    live(input.overrides.find((o) => o.deviceId === input.tv)?.tvClassId) ??
    live(input.rooms.find((r) => r.roomNumber === input.room)?.tvClassId) ??
    input.classes.find((c) => c.isDefault && ok(c)) ??
    null
  );
}

// Tiles that open a fixed screen rather than a list of items; never hidden.
const NO_ITEMS = new Set<TileType>(["cast", "wifi", "weather", "iptv", "guest-services", "films", "phone"]);
export type HomeTile = { id: string; type: TileType; label: string; icon: string; highlight: boolean; items: unknown[]; wifi?: { networkName: string; note?: string } };
export type TvHome = { className: string; theme: ThemeJson; showWelcome: boolean; showClock: boolean; showWeather: boolean; liveTv: ClassJson["liveTv"]; language?: ClassJson["language"]; announcements: PublicAnnouncement[]; tiles: HomeTile[] };

const pool = (type: TileType, c: Content): { id: string }[] => {
  switch (type) {
    case "menus": return c.menus;
    case "services": return c.services;
    case "events": return c.events;
    case "gallery": return c.gallery.filter((m) => m.type === "IMAGE");
    case "videos": return c.playlists.filter((p) => p.kind === "VIDEO" && p.items.length);
    case "music": return c.playlists.filter((p) => p.kind === "AUDIO" && p.items.length);
    case "documents": return c.documents;
    // The TV fetches the page body by slug; never ship it here.
    case "page": return c.pages.map(({ content: _drop, ...rest }: any) => rest);
    default: return [];
  }
};

function pick(tile: ClassJson["tiles"][number], c: Content): unknown[] {
  if (NO_ITEMS.has(tile.type)) return [];
  const all = pool(tile.type, c);
  if (tile.items === "all") return all;
  const byId = new Map(all.map((i) => [i.id, i]));
  return tile.items.flatMap((id) => byId.get(id) ?? []);
}

const keeps = (t: ClassJson["tiles"][number], items: unknown[]) => NO_ITEMS.has(t.type) || items.length > 0;

export function buildHome(name: string, cls: ClassJson, theme: ThemeJson, content: Content): TvHome {
  const tiles: HomeTile[] = [];
  for (const t of cls.tiles) {
    if (t.type === "iptv" && cls.liveTv === "off") continue;
    const items = pick(t, content);
    if (!keeps(t, items)) continue;
    tiles.push({ id: t.id, type: t.type, label: t.label, icon: t.icon, highlight: t.highlight ?? false, items, ...(t.wifi && { wifi: t.wifi }) });
  }
  return { className: name, theme, showWelcome: cls.showWelcome, showClock: cls.showClock, showWeather: cls.showWeather, liveTv: cls.liveTv, ...(cls.language && { language: cls.language }), announcements: cls.showAnnouncements ? content.announcements : [], tiles };
}

export function emptyTiles(cls: ClassJson, content: Content): string[] {
  return cls.tiles.filter((t) => !keeps(t, pick(t, content))).map((t) => t.id);
}
