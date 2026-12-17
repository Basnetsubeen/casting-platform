import type { ClassJson, Tile, TileType, ThemeJson } from "./schema.js";

export type LandingSeed = {
  primaryColor: string; secondaryColor: string; tertiaryColor: string; quaternaryColor: string;
  logoUrl?: string | null; backgroundImageUrl?: string | null; tvBackgroundImageUrl?: string | null;
  showDateTime: boolean; showTemperature: boolean; tvNavItems: unknown;
};

// The nav the old TV shipped with when nothing was configured.
const DEFAULT_NAV = [
  { label: "Radio", icon: "radio" }, { label: "TV", icon: "tv" }, { label: "Cast", icon: "cast", highlight: true },
  { label: "Menus", icon: "menus", view: "menus" }, { label: "Connect", icon: "link" }, { label: "Concierge", icon: "concierge" },
];

const BY_KEY: Record<string, TileType> = {
  menus: "menus", cast: "cast", link: "wifi", wifi: "wifi", concierge: "services", services: "services",
  events: "events", calendar: "events", gallery: "gallery",
};
const key = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");

export function navToTiles(nav: unknown, networkName = ""): { tiles: Tile[]; dropped: string[] } {
  const items = Array.isArray(nav) && nav.length ? nav : DEFAULT_NAV;
  const tiles: Tile[] = [];
  const dropped: string[] = [];
  for (const raw of items) {
    const e = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const label = typeof e.label === "string" ? e.label.trim() : "";
    const type = BY_KEY[key(e.view)] ?? BY_KEY[key(e.icon)];
    if (!type) { if (label) dropped.push(label); continue; }
    const tile: Tile = { id: `t${tiles.length + 1}`, type, label: (label || type).slice(0, 24), icon: typeof e.icon === "string" && e.icon ? e.icon : type, items: "all" };
    if (e.highlight === true) tile.highlight = true;
    if (type === "wifi") tile.wifi = { networkName: networkName.trim().slice(0, 60) || "HotelGuest" };
    tiles.push(tile);
  }
  return { tiles, dropped };
}

const hex = (v: string, fallback: string) => (/^#[0-9a-fA-F]{6}$/.test(v) ? v : fallback);

export function seedDefaults(l: LandingSeed, networkName?: string): {
  theme: { name: "Classic"; json: ThemeJson };
  cls: { name: "Guest room"; json: Omit<ClassJson, "themeId"> };
  dropped: string[];
} {
  const { tiles, dropped } = navToTiles(l.tvNavItems, networkName);
  return {
    theme: {
      name: "Classic",
      json: {
        colors: {
          primary: hex(l.primaryColor, "#8A6A2F"), secondary: hex(l.secondaryColor, "#23262B"),
          tertiary: hex(l.tertiaryColor, "#CCCC00"), quaternary: hex(l.quaternaryColor, "#00CC00"), text: "#FFFFFF",
        },
        logoUrl: l.logoUrl ?? null,
        backgroundImageUrl: l.tvBackgroundImageUrl || l.backgroundImageUrl || null,
        font: "modern",
        tileStyle: "rounded",
      },
    },
    cls: { name: "Guest room", json: { showWelcome: true, showClock: l.showDateTime, showWeather: l.showTemperature, showAnnouncements: false, liveTv: "off", tiles } },
    dropped,
  };
}
