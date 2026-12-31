import { existsSync, linkSync, mkdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";

type Segment = { number: number; duration: number; join: boolean; bytes: number };
// Nearly half an hour of one-second segments. Every viewer reads this playlist again every few seconds.
const MOST = 1500;

/**
 * The last minutes of one channel, so a guest can pause and go back. FFmpeg deletes a segment after half a minute;
 * a second link keeps the same data in memory without copying it.
 */
export class Rewind {
  private segments: Segment[] = [];
  private live = 0; // the first segment FFmpeg still has
  private joins = 0; // changes of source that are no longer listed
  private target = 1;
  private readonly keep: string;

  constructor(private dir: string) {
    this.keep = path.join(dir, "past");
    rmSync(this.keep, { recursive: true, force: true });
    mkdirSync(this.keep, { recursive: true });
  }

  /** Adds the new segments of the worker's own playlist, then forgets what is older than `seconds`. */
  take(text: string, seconds: number): void {
    this.target = Math.max(this.target, Number(/^#EXT-X-TARGETDURATION:(\d+)/m.exec(text)?.[1] ?? 1));
    let first: number | undefined;
    for (const m of text.matchAll(/^(#EXT-X-DISCONTINUITY\r?\n)?#EXTINF:([\d.]+),[^\n]*\nseg(\d{1,9})\.ts\r?$/gm)) {
      const number = Number(m[3]), last = this.segments.at(-1);
      first ??= number;
      if (last && number <= last.number) continue;
      const name = `seg${number}.ts`, words = `seg${number}.json`, gap = !!last && number !== last.number + 1;
      let bytes: number;
      try {
        linkSync(path.join(this.dir, name), path.join(this.keep, name));
        bytes = statSync(path.join(this.keep, name)).size;
      } catch { continue; } // already gone: the next one starts again after a gap
      try { linkSync(path.join(this.dir, words), path.join(this.keep, words)); bytes += statSync(path.join(this.keep, words)).size; } catch { /* no subtitles */ }
      if (gap) { this.live = number; while (this.segments.length) this.shift(); }
      this.segments.push({ number, duration: Number(m[2]), join: gap || !!m[1], bytes });
    }
    if (first !== undefined) this.live = Math.max(this.live, first);
    while (this.segments.length > MOST || this.held().seconds > seconds) if (!this.drop()) break;
  }

  /** Lets go of the oldest. False when only live segments are left. */
  drop(): boolean {
    if (!this.segments.length || this.segments[0].number >= this.live) return false;
    this.shift();
    return true;
  }

  /** What is kept only for going back. */
  held(): { seconds: number; bytes: number } {
    let seconds = 0, bytes = 0;
    for (const s of this.segments) {
      if (s.number >= this.live) break;
      seconds += s.duration;
      bytes += s.bytes;
    }
    return { seconds: Math.round(seconds), bytes };
  }

  file(name: string): string | null {
    const n = /^seg(\d{1,9})\.(?:ts|json)$/.exec(name)?.[1];
    return n !== undefined && this.segments.some((s) => s.number === Number(n)) && existsSync(path.join(this.keep, name)) ? path.join(this.keep, name) : null;
  }

  playlist(): Buffer | undefined {
    if (!this.segments.length) return;
    // Some TVs would start a long playlist at its beginning. Three segments from the end is the usual place.
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3", `#EXT-X-TARGETDURATION:${this.target}`, `#EXT-X-MEDIA-SEQUENCE:${this.segments[0].number}`,
      `#EXT-X-DISCONTINUITY-SEQUENCE:${this.joins}`, `#EXT-X-START:TIME-OFFSET=-${this.target * 3}`];
    for (const s of this.segments) {
      if (s.join) lines.push("#EXT-X-DISCONTINUITY");
      lines.push(`#EXTINF:${s.duration},`, `seg${s.number}.ts`);
    }
    return Buffer.from(lines.join("\n") + "\n");
  }

  private shift(): void {
    const s = this.segments.shift()!;
    if (s.join) this.joins++;
    for (const kind of ["ts", "json"]) rmSync(path.join(this.keep, `seg${s.number}.${kind}`), { force: true });
  }
}
