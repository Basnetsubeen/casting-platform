import { closeSync, openSync, readSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/** One choice of subtitles. `page` is the teletext page (0x888) or the picture page, `extra` the page that several languages share. */
export type SubtitleTrack = { id: string; pid: number; kind: "teletext" | "dvb"; page: number; extra: number };

// What is kept until the next piece of the picture. Real subtitles are far smaller.
const MOST = 2 * 1024 * 1024, HEAD = 256 * 1024;

const FLIP = Uint8Array.from({ length: 256 }, (_, b) => { let r = 0; for (let i = 0; i < 8; i++) if (b & (1 << i)) r |= 128 >> i; return r; });
const DIGIT = new Map([0x15, 0x02, 0x49, 0x5e, 0x64, 0x73, 0x38, 0x2f, 0xd0, 0xc7, 0x8c, 0x9b, 0xa1, 0xb6, 0xfd, 0xea].map((code, value) => [code, value]));

const pidOf = (p: Buffer) => p.readUInt16BE(1) & 0x1fff;
/** Where the contents of a packet start. 188 when it has none. */
const inside = (p: Buffer) => (p[3] & 0x10 ? Math.min(188, 4 + (p[3] & 0x20 ? 1 + p[4] : 0)) : 188);
function timeOf(b: Buffer): number | null {
  if (b.length < 14 || b.readUIntBE(0, 3) !== 1 || !(b[7] & 0x80)) return null;
  return ((b[9] >> 1) & 7) * 2 ** 30 + (b[10] << 22) + ((b[11] >> 1) << 15) + (b[12] << 7) + (b[13] >> 1);
}

/**
 * The subtitles of one channel, collected from the second stream FFmpeg writes. It runs on the clock of the picture.
 * The TV draws them, so they cost this device next to nothing and stay with the picture when a guest goes back.
 */
export class Subtitles {
  private rest = Buffer.alloc(0);
  private pmtPid = -1;
  private pids = new Map<number, number>(); // FFmpeg's number for a stream, and the broadcaster's
  private open = new Map<number, Buffer[]>();
  private reading = new Map<string, boolean>(); // a teletext magazine is in a page we want
  private units: [number, number, string][] = [];
  private bytes = 0;

  constructor(private readonly tracks: SubtitleTrack[]) {}

  push(chunk: Buffer): void {
    const data = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk;
    let at = 0;
    for (; at + 188 <= data.length; at += 188) {
      if (data[at] !== 0x47) { at = data.indexOf(0x47, at + 1) - 188; if (at < -187) { this.rest = Buffer.alloc(0); return; } continue; }
      this.packet(data.subarray(at, at + 188));
    }
    this.rest = Buffer.from(data.subarray(at));
  }

  private packet(p: Buffer): void {
    const pid = pidOf(p), at = inside(p), starts = !!(p[1] & 0x40);
    if (at >= 188) return;
    if (pid === 0 && starts) { const s = at + 1 + p[at]; if (s + 12 <= 188) this.pmtPid = p.readUInt16BE(s + 10) & 0x1fff; return; }
    if (pid === this.pmtPid && starts) return this.table(p.subarray(at + 1 + p[at]));
    const source = this.pids.get(pid);
    if (source === undefined) return;
    if (starts) { this.finish(pid, source); this.open.set(pid, []); }
    const parts = this.open.get(pid);
    if (!parts) return;
    parts.push(Buffer.from(p.subarray(at)));
    // The length is in the first six bytes, so a subtitle needs no next one to be complete.
    const length = parts[0].length > 5 ? parts[0].readUInt16BE(4) + 6 : 0;
    if (length > 6 && parts.reduce((n, b) => n + b.length, 0) >= length) this.finish(pid, source);
  }

  /** FFmpeg keeps the order but not the numbers. With one missing nobody knows which is which, so then there are none. */
  private table(s: Buffer): void {
    if (s[0] !== 2 || s.length < 12) return;
    const end = Math.min(s.length, 3 + (s.readUInt16BE(1) & 0xfff) - 4), found: number[] = [];
    for (let at = 12 + (s.readUInt16BE(10) & 0xfff); at + 5 <= end; ) {
      const next = at + 5 + (s.readUInt16BE(at + 3) & 0xfff);
      for (let d = at + 5; d + 2 <= Math.min(next, end); d += 2 + s[d + 1]) if (s[d] === 0x56 || s[d] === 0x59) { found.push(s.readUInt16BE(at + 1) & 0x1fff); break; }
      at = next;
    }
    const wanted = [...new Set(this.tracks.map((t) => t.pid))];
    this.pids = new Map(found.length === wanted.length ? found.map((pid, i) => [pid, wanted[i]]) : []);
  }

  private finish(pid: number, source: number): void {
    const parts = this.open.get(pid);
    this.open.delete(pid);
    if (!parts?.length) return;
    const pes = Buffer.concat(parts), pts = timeOf(pes);
    if (pts === null) return;
    const body = pes.subarray(9 + pes[8]), data = this.tracks.some((t) => t.pid === source && t.kind === "teletext") ? this.pages(source, body) : body;
    if (!data.length) return;
    const text = data.toString("base64");
    while (this.units.length && this.bytes + text.length > MOST) this.bytes -= this.units.shift()![2].length;
    this.units.push([source, pts, text]);
    this.bytes += text.length;
  }

  /** Only the lines of the subtitle pages. A teletext service has hundreds of others. */
  private pages(source: number, body: Buffer): Buffer {
    const kept: Buffer[] = [];
    for (let at = 1; at + 46 <= body.length; at += 46) {
      const line = body.subarray(at, at + 46);
      if ((line[0] !== 2 && line[0] !== 3) || line[1] !== 0x2c) continue;
      const digit = (i: number) => DIGIT.get(FLIP[line[i]]), a = digit(4), b = digit(5);
      if (a === undefined || b === undefined) continue;
      const magazine = a & 7 || 8, row = (a >> 3) | (b << 1), key = `${source}/${magazine}`;
      if (row === 0) {
        const units = digit(6), tens = digit(7), page = units === undefined || tens === undefined ? -1 : (magazine << 8) | (tens << 4) | units;
        this.reading.set(key, this.tracks.some((t) => t.pid === source && t.page === page));
      }
      if (row <= 26 && this.reading.get(key)) kept.push(line);
    }
    return Buffer.concat(kept);
  }

  /** What belongs with a finished piece of the picture: everything since the piece before. The times say when to show it. */
  take(file: string): string | undefined {
    const start = startOf(file);
    if (start === null) return;
    const units = this.units;
    this.units = [];
    this.bytes = 0;
    return JSON.stringify({ start, tracks: this.tracks, units });
  }
}

/** Beside the piece of the picture it belongs to, and gone a little after it. */
export function saveWords(dir: string, number: number, text: string | undefined): void {
  if (text) try { writeFileSync(path.join(dir, `seg${number}.json`), text); } catch { /* the picture goes on without them */ }
  rmSync(path.join(dir, `seg${number - 16}.json`), { force: true });
}

/** When a piece of the picture starts, on its own clock. */
function startOf(file: string): number | null {
  const head = Buffer.alloc(HEAD), first = new Map<number, number>();
  let n = 0;
  try {
    const fd = openSync(file, "r");
    try { n = readSync(fd, head, 0, HEAD, 0); } finally { closeSync(fd); }
  } catch { return null; }
  for (let at = 0; at + 188 <= n && head[at] === 0x47; at += 188) {
    const p = head.subarray(at, at + 188), pid = pidOf(p), pts = p[1] & 0x40 && !first.has(pid) ? timeOf(p.subarray(inside(p))) : null;
    if (pts !== null) first.set(pid, pts);
  }
  if (!first.size) return null;
  // The clock goes back to zero once a day. Close to that, the larger number is the earlier one.
  const all = [...first.values()], wraps = Math.max(...all) - Math.min(...all) > 2 ** 32;
  return Math.min(...(wraps ? all.filter((v) => v > 2 ** 32) : all));
}
