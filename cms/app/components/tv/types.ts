// Mirrors backend/src/tv/schema.ts and routes.ts (ThemeOut, ClassOut, Tile, TvHome).

export const TILE_TYPES = ["cast", "menus", "services", "events", "page", "gallery", "wifi", "weather", "videos", "music", "documents", "iptv", "guest-services", "films", "phone"] as const;
export type TileType = (typeof TILE_TYPES)[number];
export type Font = "classic" | "modern" | "rounded";
export type TileStyle = "rounded" | "square" | "pill";

export type ThemeJson = {
  scene?: "auto" | "day" | "dusk" | "plain";
  dayStart?: number;
  duskStart?: number;
  motion?: boolean;
  idleClock?: boolean;
  idleSeconds?: 0 | 30 | 60 | 120 | 300;
  colors: { primary: string; secondary: string; tertiary: string; quaternary: string; text: string };
  backgroundImageUrl?: string | null;
  backgroundVideoId?: string | null;
  logoUrl?: string | null;
  font: Font;
  tileStyle: TileStyle;
};

export type Tile = {
  id: string;
  type: TileType;
  label: string;
  icon: string;
  highlight?: boolean;
  items: "all" | string[];
  wifi?: { networkName: string; note?: string };
};

export type ClassJson = {
  themeId: string;
  showWelcome: boolean;
  showClock: boolean;
  showWeather: boolean;
  liveTv: "lg-native" | "appliance-hls" | "off";
  showAnnouncements: boolean;
  /** Missing means English. */
  language?: string;
  tiles: Tile[];
};

export type ThemeOut = { id: string; name: string; version: number; draft: ThemeJson; published: ThemeJson | null; publishedAt: string | null; hasDraft: boolean; classes: number };
export type ClassOut = { id: string; name: string; version: number; isDefault: boolean; draft: ClassJson; published: ClassJson | null; publishedAt: string | null; hasDraft: boolean; rooms: number; warnings: string[] };

export type HomeTile = { id: string; type: TileType; label: string; icon: string; highlight: boolean; items: unknown[]; wifi?: { networkName: string; note?: string } };
export type TvHome = { className: string; theme: ThemeJson; showWelcome: boolean; showClock: boolean; showWeather: boolean; liveTv: "lg-native" | "appliance-hls" | "off"; language?: string; announcements: unknown[]; tiles: HomeTile[] };
/** The languages the TV has words for (backend/src/tv/schema.ts). */
export const TV_LANGUAGES = ["en", "de", "fr", "es", "it", "pt", "zh", "ja", "ko"];
export type PreviewHome = TvHome & { themeHasDraft: boolean };

/** Item choices for a tile's picker; `hidden` items are inactive and skipped on the TV. */
export type PickItem = { id: string; name: string; hidden: boolean };
export type ContentLists = Record<"menus" | "services" | "events" | "page" | "gallery" | "videos" | "music" | "documents", PickItem[]>;

export const UNSAVED = "You have unsaved changes. Leave without saving?";
export const STALE = "Someone else changed this — reload";

export const TYPE_LABEL: Record<TileType, string> = {
  cast: "Cast", menus: "Menus", services: "Services", events: "Events", page: "Page", gallery: "Gallery", wifi: "Wi-Fi", weather: "Weather & flights", videos: "Videos", music: "Music", documents: "Documents", iptv: "Live TV", "guest-services": "Guest services", films: "Films to rent", phone: "Phone calls",
};
// Names NavIcon draws in tv-landing.
export const ICONS = ["cast", "menus", "services", "events", "page", "gallery", "wifi", "weather", "concierge", "link", "tv", "phone", "radio", "videos", "music", "documents"] as const;

/** Moves item i by d (−1 up, +1 down); out-of-range moves return the list unchanged. */
export function move<T>(list: T[], i: number, d: number): T[] {
  const j = i + d;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

export const badge = { fontSize: 12, padding: "1px 6px", borderRadius: 999, border: "1px solid var(--line)", background: "var(--canvas)", whiteSpace: "nowrap" } as const;
