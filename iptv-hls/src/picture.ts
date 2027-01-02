import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

export const KINDS = ["IMAGE", "VIDEO", "LOGO"] as const, WIDTHS = [960, 1920] as const, TYPE = { IMAGE: "image/jpeg", VIDEO: "image/webp", LOGO: "image/png" } as const;
export type Kind = (typeof KINDS)[number];
const HEIGHT = 650, SECONDS = 15, MOST_IN = 250 * 1024 ** 2, MOST_OUT = 4 * 1024 ** 2;
const run = (args: string[]) => promisify(execFile)("ffmpeg", args, { timeout: 90_000 }).then(() => undefined);

/** A film becomes a moving picture without sound, drawn at two thirds of the size: a Chromecast has to unpack every frame itself. */
function args(kind: Kind, width: number, from: string, to: string, [fps, quality]: [number, number]) {
  const scale = kind === "VIDEO" ? 2 / 3 : 1, w = width * scale, h = 2 * Math.round((HEIGHT * scale) / 2), fill = `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`;
  return ["-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file", "-threads", "2", ...(kind === "VIDEO" ? ["-t", String(SECONDS)] : []), "-i", from, "-an",
    ...(kind === "VIDEO" ? ["-vf", `fps=${fps},${fill}`, "-c:v", "libwebp_anim", "-quality", String(quality), "-loop", "0"]
      : ["-frames:v", "1", "-vf", kind === "LOGO" ? "scale=420:120:force_original_aspect_ratio=decrease" : fill, ...(kind === "LOGO" ? [] : ["-q:v", "4"])]), to];
}

/** Makes a hotel's photo or film small enough for the page on a Chromecast. One at a time, so live TV keeps its power. */
export class Pictures {
  private busy = false;
  constructor(private readonly dir: string, private readonly tool = run, private readonly most = MOST_IN) {}
  async make(body: Readable, kind: Kind, width: number): Promise<Buffer | "busy" | "big" | "unreadable"> {
    if (this.busy) { body.resume(); return "busy"; }
    this.busy = true;
    const dir = await mkdtemp(path.join(this.dir, "picture-")).catch((error) => { this.busy = false; throw error; });
    try {
      const from = path.join(dir, "in"), to = path.join(dir, "out." + TYPE[kind].split("/")[1]);
      let size = 0;
      // What is over the limit is read but not kept. Cutting it off would also cut off the answer.
      const limit = new Transform({ transform: (part, _e, done) => ((size += part.length) > this.most ? done() : done(null, part)) });
      await pipeline(body, limit, createWriteStream(from));
      if (size > this.most) return "big";
      // A busy film is tried again with less detail, as the whole page has to cross the Wi-Fi at once.
      for (const detail of [[12, 75], [8, 45]] as [number, number][]) {
        try { await this.tool(args(kind, width, from, to, detail)); } catch { return "unreadable"; }
        const made = await stat(to).catch(() => null);
        if (!made?.size) return "unreadable";
        if (made.size <= MOST_OUT) return await readFile(to);
      }
      return "big";
    } finally { this.busy = false; await rm(dir, { recursive: true, force: true }); }
  }
}
