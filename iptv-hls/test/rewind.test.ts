import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Rewind } from "../src/rewind.js";

let dir: string;
/** What FFmpeg leaves behind: a short playlist and the segments it names. */
const window = (first: number, last: number, o: { join?: number; size?: number } = {}) => {
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:4", `#EXT-X-MEDIA-SEQUENCE:${first}`];
  for (let n = first; n <= last; n++) {
    writeFileSync(path.join(dir, `seg${n}.ts`), Buffer.alloc(o.size ?? 10));
    if (n === o.join) lines.push("#EXT-X-DISCONTINUITY");
    lines.push("#EXTINF:4.000000,", `seg${n}.ts`);
  }
  return lines.join("\n") + "\n";
};
const names = (r: Rewind) => [...r.playlist()!.toString().matchAll(/^seg(\d+)\.ts$/gm)].map((m) => Number(m[1]));
const tag = (r: Rewind, name: string) => new RegExp(`^#EXT-X-${name}:(.+)$`, "m").exec(r.playlist()!.toString())?.[1];

describe("rewinding live TV", () => {
  beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), "rewind-")); });

  it("keeps what FFmpeg has already let go, and starts a player near the live end", () => {
    const r = new Rewind(dir);
    r.take(window(0, 5), 60);
    r.take(window(4, 9), 60);
    expect(names(r)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(tag(r, "MEDIA-SEQUENCE")).toBe("0");
    expect(tag(r, "START")).toBe("TIME-OFFSET=-12");
    expect(existsSync(r.file("seg0.ts")!)).toBe(true);
    expect(r.held()).toEqual({ seconds: 16, bytes: 40 });
  });

  it("forgets what is older than the hotel allows, and its file", () => {
    const r = new Rewind(dir);
    r.take(window(0, 5), 12);
    const old = r.file("seg0.ts")!;
    r.take(window(4, 9), 12);
    expect(names(r)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(tag(r, "MEDIA-SEQUENCE")).toBe("1");
    expect(existsSync(old)).toBe(false);
    expect(r.file("seg0.ts")).toBeNull();
  });

  it("counts a change of source that has scrolled away, so players stay in step", () => {
    const r = new Rewind(dir);
    r.take(window(0, 3, { join: 2 }), 60);
    expect(tag(r, "DISCONTINUITY-SEQUENCE")).toBe("0");
    r.take(window(4, 9), 4);
    expect(names(r)[0]).toBe(3);
    expect(tag(r, "DISCONTINUITY-SEQUENCE")).toBe("1");
  });

  it("lets go of the oldest first when memory is short, but never of what is live", () => {
    const r = new Rewind(dir);
    r.take(window(0, 5), 60);
    r.take(window(4, 9), 60);
    expect(r.drop()).toBe(true);
    expect(names(r)[0]).toBe(1);
    while (r.drop());
    expect(names(r)).toEqual([4, 5, 6, 7, 8, 9]);
  });

  it("starts again after a gap instead of numbering wrongly", () => {
    const r = new Rewind(dir);
    r.take(window(0, 5), 60);
    r.take(window(20, 25), 60);
    expect(names(r)).toEqual([20, 21, 22, 23, 24, 25]);
    expect(r.playlist()!.toString()).toContain("#EXT-X-DISCONTINUITY\n#EXTINF:4,\nseg20.ts");
  });

  it("only hands out its own segments", () => {
    const r = new Rewind(dir);
    r.take(window(0, 5), 60);
    for (const name of ["../seg0.ts", "index.m3u8", "seg99.ts"]) expect(r.file(name), name).toBeNull();
  });
});
