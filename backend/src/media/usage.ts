import type { ClassJson, ThemeJson } from "../tv/schema.js";
import type { MediaItem, Playlist } from "./store.js";

type Ctx = {
  items: MediaItem[]; playlists: Playlist[];
  classes: { name: string; draft: ClassJson; published: ClassJson | null }[];
  themes: { name: string; draft: ThemeJson; published: ThemeJson | null }[];
};

/** One line per place the item or playlist is used; draft and published matches collapse into one. */
export function mediaUsage(target: { kind: "item" | "playlist"; id: string }, ctx: Ctx): string[] {
  const { kind, id } = target;
  const item = kind === "item" ? ctx.items.find((i) => i.id === id) : undefined;
  // Which tile types can pick this target.
  const tileTypes: string[] = kind === "playlist" ? ["videos", "music"] : item?.type === "IMAGE" ? ["gallery"] : item?.type === "PDF" ? ["documents"] : [];
  const lines: string[] = [];
  if (kind === "item") {
    for (const p of ctx.playlists) if (p.itemIds.includes(id)) lines.push(`Playlist "${p.name}"`);
    for (const i of ctx.items) if (i.posterId === id) lines.push(`Poster of "${i.title}"`);
  }
  for (const c of ctx.classes)
    for (const t of [...c.draft.tiles, ...(c.published?.tiles ?? [])])
      if (tileTypes.includes(t.type) && Array.isArray(t.items) && t.items.includes(id)) lines.push(`Tile "${t.label}" in class "${c.name}"`);
  if (item?.type === "VIDEO")
    for (const th of ctx.themes) if (th.draft.backgroundVideoId === id || th.published?.backgroundVideoId === id) lines.push(`Background of theme "${th.name}"`);
  return [...new Set(lines)];
}
