import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, expect, it } from "vitest";
import { Recorder } from "../src/recorder.js";

const GIB = 1024 ** 3, HOUR = 3_600_000;
let root: string, live: string, now: number, free: number, r: Recorder;
const make = () => new Recorder(root, { now: () => now, disk: () => ({ free, size: 100 * GIB }) });
beforeEach(() => {
  const base = mkdtempSync(path.join(tmpdir(), "rec-"));
  root = path.join(base, "past"); live = path.join(base, "live"); mkdirSync(live);
  now = 1_800_000_000_000; free = 80 * GIB; r = make();
  r.configure(24, 10 * GIB, ["one"]);
});
/** The worker writes one-second segments and lists the newest six. */
function run(from: number, count: number, opts: { id?: string; join?: number } = {}) {
  for (let n = from; n < from + count; n++) {
    now += 1000;
    writeFileSync(path.join(live, `seg${n}.ts`), `[${n}]`);
    const list = Array.from({ length: Math.min(6, n + 1) }, (_, i) => n - Math.min(5, n) + i);
    r.take(opts.id ?? "one", live, "#EXTM3U\n" + list.map((k) => `${k === opts.join ? "#EXT-X-DISCONTINUITY\n" : ""}#EXTINF:1.000,\nseg${k}.ts\n`).join(""));
  }
}
const files = (id = "one") => readdirSync(path.join(root, id)).filter((f) => f.endsWith(".ts")).sort();
const played = (text: string) => text.match(/^\d+.*\.ts$/gm)!.map((f) => readFileSync(path.join(root, "one", f), "utf8")).join("");

it("keeps every picture once and in order, in ten-second pieces", () => {
  const began = now;
  run(0, 60);
  expect(files()).toHaveLength(6);
  const text = r.playlist("one", began, began + 60_000)!;
  expect(played(text)).toBe(Array.from({ length: 60 }, (_, i) => `[${i}]`).join(""));
  expect(text).toContain("#EXT-X-TARGETDURATION:10");
  expect(text).toContain("#EXT-X-ENDLIST");
  expect(text).not.toContain("DISCONTINUITY\n");
  expect(r.status().channels).toEqual([{ id: "one", from: began, to: began + 60_000, bytes: expect.any(Number) }]);
});
it("plays one programme, and grows while it is still on the air", () => {
  const began = now;
  run(0, 100);
  expect(played(r.playlist("one", began + 30_000, began + 50_000)!)).toBe(Array.from({ length: 20 }, (_, i) => `[${i + 30}]`).join(""));
  const on = r.playlist("one", began + 50_000, began + 200_000)!;
  expect(on).toContain("PLAYLIST-TYPE:EVENT");
  expect(on).not.toContain("ENDLIST");
  now = began + 300_000;
  expect(r.playlist("one", began + 50_000, began + 200_000)).toContain("ENDLIST");
  expect(r.playlist("one", began - 90_000, began - 50_000)).toBeNull();
  expect(r.playlist("two", began, now)).toBeNull();
});
it("marks a change of source, a missed stretch and a restarted channel", () => {
  const began = now;
  run(0, 25, { join: 15 });
  run(40, 10);
  run(0, 10);
  const text = r.playlist("one", began, now)!;
  expect(text.match(/DISCONTINUITY\n/g)).toHaveLength(3);
  expect(played(text)).toContain("[14][15]");
  expect(played(text)).not.toContain("[24][40][40]");
});
it("carries on after a restart, and drops the piece that was being written", () => {
  run(0, 25);
  const before = files();
  r = make();
  r.configure(24, 10 * GIB, ["one"]);
  expect(files()).toEqual(before);
  expect(readdirSync(path.join(root, "one"))).not.toContain("open");
  expect(r.status().channels[0]).toMatchObject({ id: "one" });
  run(25, 10);
  expect(files()).toHaveLength(before.length + 1);
});
it("lets the oldest go by age, by size, and before the disk is nearly full", () => {
  run(0, 60);
  now += 24 * HOUR - 30_000;
  r.configure(24, 10 * GIB, ["one"]);
  expect(files()).toHaveLength(3);
  r.configure(24, 100, ["one"]);
  expect(files()).toHaveLength(2);
  free = 10 * GIB - 1;
  r.configure(24, 10 * GIB, ["one"]);
  expect(files()).toHaveLength(1);
});
it("keeps nothing when it is off, and never records a channel nobody chose", () => {
  run(0, 20, { id: "two" });
  run(20, 20);
  expect(r.status().channels.map((c) => c.id)).toEqual(["one"]);
  r.configure(0, 10 * GIB, ["one"]);
  expect(files()).toEqual([]);
  expect(r.wants("one")).toBe(false);
});
it("only opens its own files", () => {
  run(0, 10);
  expect(r.file("one", files()[0])).toBe(path.join(root, "one", files()[0]));
  for (const bad of ["../live/seg0.ts", "open", "1800000000000-10000-c.ts.bak"]) expect(r.file("one", bad)).toBeNull();
});
