import { z } from "zod";

export const TILE_TYPES = ["cast", "menus", "services", "events", "page", "gallery", "wifi", "weather", "videos", "music", "documents", "iptv", "guest-services", "films", "phone"] as const;
export const TV_LANGUAGES = ["en", "de", "fr", "es", "it", "pt", "zh", "ja", "ko"] as const;
export const FONTS = ["classic", "modern", "rounded"] as const;
export const TILE_STYLES = ["rounded", "square", "pill"] as const;
export type TileType = (typeof TILE_TYPES)[number];
export type Font = (typeof FONTS)[number];
export type TileStyle = (typeof TILE_STYLES)[number];

const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const url = z.string().trim().max(500).nullish();

export const themeJson = z.object({
  scene: z.enum(["auto", "day", "dusk", "plain"]).optional(),
  dayStart: z.number().int().min(0).max(22).optional(),
  duskStart: z.number().int().min(1).max(23).optional(),
  motion: z.boolean().optional(),
  idleClock: z.boolean().optional(),
  idleSeconds: z.union([z.literal(0), z.literal(30), z.literal(60), z.literal(120), z.literal(300)]).optional(),
  colors: z.object({ primary: colour, secondary: colour, tertiary: colour, quaternary: colour, text: colour }),
  backgroundImageUrl: url,
  logoUrl: url,
  backgroundVideoId: z.string().min(1).max(60).nullish(),
  font: z.enum(FONTS),
  tileStyle: z.enum(TILE_STYLES),
}).refine(t => (t.dayStart ?? 6) < (t.duskStart ?? 18), {
  message: "Day must start before dusk", path: ["dayStart"],
});
export type ThemeJson = z.infer<typeof themeJson>;

export const tileSchema = z
  .object({
    id: z.string().trim().min(1).max(40),
    type: z.enum(TILE_TYPES),
    label: z.string().trim().min(1).max(24),
    icon: z.string().trim().min(1).max(40),
    highlight: z.boolean().optional(),
    items: z.union([z.literal("all"), z.array(z.string().min(1)).max(100)]),
    wifi: z.object({ networkName: z.string().trim().min(1).max(60), note: z.string().trim().max(200).optional() }).optional(),
  })
  .superRefine((t, ctx) => {
    if (t.type === "page" && !(Array.isArray(t.items) && t.items.length === 1)) ctx.addIssue({ code: "custom", path: ["items"], message: "A page tile needs exactly one page" });
    if (t.type === "wifi" && !t.wifi) ctx.addIssue({ code: "custom", path: ["wifi"], message: "A Wi-Fi tile needs a network name" });
  });
export type Tile = z.infer<typeof tileSchema>;

export const classJson = z
  .object({
    themeId: z.string().min(1),
    showWelcome: z.boolean(),
    showClock: z.boolean(),
    showWeather: z.boolean(),
    showAnnouncements: z.boolean(),
    liveTv: z.enum(["lg-native", "appliance-hls", "off"]).default("off"),
    /** What the TV speaks until a guest or their booking says otherwise. The words are in tv-landing/src/i18n. */
    language: z.enum(TV_LANGUAGES).optional(),
    tiles: z.array(tileSchema).max(12),
  })
  .refine((c) => new Set(c.tiles.map((t) => t.id)).size === c.tiles.length, { message: "Tile ids must be unique", path: ["tiles"] });
export type ClassJson = z.infer<typeof classJson>;
