import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import type { PrismaClient } from "@prisma/client";
import type { Shot } from "./cast-page.js";
import { readCastProgram } from "./cast-program.js";
import { EXT } from "./media/routes.js";

/** Six take turns: the whole page, with everything on it, crosses the room's Wi-Fi at once. */
const MOST = 6, REST = 10 * 60_000, UPLOAD = /^\/media\/files\/([\w-]{1,128})$/;
/** Our own view by day and at dusk, until the hotel has chosen something. */
const SCENE: Shot[] = [{ key: "scene-day.jpeg", seconds: 20 }, { key: "scene-dusk.jpeg", seconds: 20 }], OURS = /^[\w-]+\.(webp|jpeg|png)$/;
export type Kind = "IMAGE" | "VIDEO" | "LOGO";
export type MakePicture = (file: Readable, kind: Kind, width: number) => Promise<Buffer | "busy" | "big" | "unreadable" | "down">;
type Want = { key: string; title: string; path: string; kind: Kind; width: number; seconds: number };
/** What is ready for the page, and what the hotel chose that isn't on it. */
export type CastMedia = { shots: Shot[]; two: boolean; logo: string | null; preparing: number; failed: { title: string; why: string }[]; links: number };
const WHY = { big: "It is too big. Choose a shorter or smaller one.", unreadable: "It can’t be read.", down: "The TV streaming service, which prepares it, does not answer." };

/** The hotel's photos and films, made small enough for a Chromecast and kept beside the uploads. */
export function castMedia(db: PrismaClient, { dir, make, now = Date.now }: { dir: string; make: MakePicture; now?: () => number }) {
  const store = join(dir, ".cast"), failed = new Map<string, { title: string; why: string; until: number }>();
  const ready = async () => new Set((await readdir(store).catch(() => [] as string[])).filter((f) => OURS.test(f)));
  async function wanted(two: boolean) {
    const [program, page] = await Promise.all([readCastProgram(db), db.hotelLandingPage.findFirst({ select: { heroImageUrl: true, logoUrl: true } })]);
    const idOf = (url?: string | null) => UPLOAD.exec(url ?? "")?.[1];
    const hero = idOf(page?.heroImageUrl), logoId = idOf(page?.logoUrl), chosen = program.slides.flatMap((s) => { const id = idOf(s.url); return id ? [{ id, seconds: s.seconds }] : []; }).slice(0, MOST);
    if (!program.slides.length && hero) chosen.push({ id: hero, seconds: 10 });
    const files = new Map((await db.mediaGallery.findMany({ where: { id: { in: [...chosen.map((c) => c.id), ...(logoId ? [logoId] : [])] }, uploaded: true, isActive: true }, select: { id: true, title: true, type: true, mime: true } })).map((f) => [f.id, f]));
    const width = two && chosen.length > 1 ? 960 : 1920;
    const want = (id: string, seconds: number, logo = false): Want[] => {
      const f = files.get(id);
      if (!f?.mime || !EXT[f.mime] || (f.type !== "IMAGE" && (logo || f.type !== "VIDEO"))) return [];
      const kind: Kind = logo ? "LOGO" : f.type;
      return [{ key: `${id}-${logo ? "logo.png" : width + (kind === "VIDEO" ? ".webp" : ".jpeg")}`, title: f.title, path: join(dir, `${id}.${EXT[f.mime]}`), kind, width, seconds }];
    };
    return { shots: chosen.flatMap((c) => want(c.id, c.seconds)), logo: logoId ? want(logoId, 0, true)[0] : undefined, links: program.slides.filter((s) => !idOf(s.url)).length };
  }
  async function look(two: boolean): Promise<CastMedia> {
    const [{ shots, logo, links }, have] = await Promise.all([wanted(two), ready()]), all = logo ? [...shots, logo] : shots;
    const bad = all.flatMap((w) => { const f = have.has(w.key) ? undefined : failed.get(w.key); return f && f.until > now() ? [{ title: f.title, why: f.why }] : []; });
    const here = shots.filter((s) => have.has(s.key)).map(({ key, seconds }) => ({ key, seconds }));
    return { shots: here.length ? here : SCENE, two: two && here.length > 1, logo: logo && have.has(logo.key) ? logo.key : null, links, failed: bad, preparing: all.filter((w) => !have.has(w.key)).length - bad.length };
  }
  async function work(two: boolean) {
    const { shots, logo } = await wanted(two), all = logo ? [...shots, logo] : shots, have = await ready();
    for (const w of new Map(all.map((w) => [w.key, w])).values()) {
      if (have.has(w.key) || (failed.get(w.key)?.until ?? 0) > now()) continue;
      const file = createReadStream(w.path);
      const made = await make(file, w.kind, w.width).catch(() => "down" as const).finally(() => file.destroy());
      if (made === "busy") return;
      if (typeof made === "string") { failed.set(w.key, { title: w.title, why: WHY[made], until: now() + (made === "down" ? 60_000 : REST) }); continue; }
      failed.delete(w.key);
      await mkdir(store, { recursive: true });
      await writeFile(join(store, w.key + ".new"), made);
      await rename(join(store, w.key + ".new"), join(store, w.key));
    }
    // Only names this file makes. What the hotel no longer uses can be made again from the upload.
    const keep = new Set(all.map((w) => w.key));
    for (const f of have) if (!keep.has(f)) await rm(join(store, f), { force: true });
  }
  let busy: Promise<void> | null = null;
  return {
    look,
    /** Makes what is missing. Calls that come meanwhile wait for the same work. */
    prepare: (two: boolean) => (busy ??= work(two).finally(() => { busy = null; })),
    /** Puts the pictures into the page. A picture on a page can't load others by itself. */
    async fill(svg: string) {
      const keys = new Set([...svg.matchAll(/href="media:([\w.-]+)"/g)].map((m) => m[1])), data = new Map<string, string>();
      for (const key of keys) {
        const bytes = SCENE.some((s) => s.key === key) ? await readFile(new URL("../data/" + key.replace("scene", "cast"), import.meta.url)) : OURS.test(key) ? await readFile(join(store, key)).catch(() => null) : null;
        data.set(key, bytes ? `data:image/${key.split(".")[1]};base64,${bytes.toString("base64")}` : "data:,");
      }
      return svg.replace(/href="media:([\w.-]+)"/g, (_, key: string) => `href="${data.get(key)}"`);
    },
  };
}
