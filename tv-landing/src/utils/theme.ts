import type { HomeTile, ThemeJson } from "../types/tvHome";

const FONTS = {
  classic: '"Newsreader", Georgia, serif',
  modern: '"DM Sans", system-ui, sans-serif',
  rounded: 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif',
};
const RADIUS = { rounded: "12px", square: "0", pill: "999px" };

export function themeVars(t: ThemeJson): Record<string, string> {
  return {
    "--tv-primary": t.colors.primary,
    "--tv-secondary": t.colors.secondary,
    "--tv-tertiary": t.colors.tertiary,
    "--tv-quaternary": t.colors.quaternary,
    "--tv-text": t.colors.text,
    "--tv-font": FONTS[t.font],
    "--tv-tile-radius": RADIUS[t.tileStyle],
  };
}

export function tileHref(tile: HomeTile, room: string, tv: string | null): string {
  const r = `room=${encodeURIComponent(room)}`;
  const t = tv ? `&tv=${encodeURIComponent(tv)}` : "";
  if (tile.type === "cast") return `?${r}${t}`;
  if (tile.type === "page") {
    const slug = (tile.items[0] as { slug?: string } | undefined)?.slug ?? "";
    return `?view=page&slug=${encodeURIComponent(slug)}&${r}${t}`;
  }
  return `?view=${tile.type}&${r}&tile=${encodeURIComponent(tile.id)}${t}`;
}
