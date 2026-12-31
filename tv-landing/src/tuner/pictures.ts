// Subtitles that arrive as small pictures (ETSI EN 300 743).

export type PictureScreen = { kind: "pictures"; width: number; height: number; /** Seconds, unless something new comes first. */ seconds: number;
  items: { x: number; y: number; w: number; h: number; rgba: Uint8ClampedArray<ArrayBuffer> }[] };
type Region = { w: number; h: number; depth: number; clut: number; pixels: Uint8Array; objects: { id: number; x: number; y: number }[] };
type Clut = Uint8ClampedArray[]; // RGBA for 2, 4 and 8 bits

// A broadcaster decides these numbers, so a TV never makes room for more than a few full screens.
const MOST_PIXELS = 3 * 1920 * 1080, MOST_ITEMS = 64;

/** The colours a decoder starts with. */
const standard = (() => {
  const on = (i: number, bit: number, v: number) => (i & bit ? v : 0);
  const make = (n: number, of: (i: number) => number[]) => { const c = new Uint8ClampedArray(n * 4); for (let i = 1; i < n; i++) c.set(of(i), i * 4); return c; };
  const two = make(4, (i) => [[0, 0, 0, 0], [255, 255, 255, 255], [0, 0, 0, 255], [127, 127, 127, 255]][i]);
  const four = make(16, (i) => { const v = i < 8 ? 255 : 127; return [on(i, 1, v), on(i, 2, v), on(i, 4, v), 255]; });
  const eight = make(256, (i) => {
    if (i < 8) return [on(i, 1, 255), on(i, 2, 255), on(i, 4, 255), 63];
    const kind = i & 0x88, base = kind === 0x80 ? 127 : 0, low = kind & 0x80 ? 43 : 85, high = kind & 0x80 ? 85 : 170;
    return [...[1, 2, 4].map((b) => base + on(i, b, low) + on(i, b << 4, high)), kind === 0x08 ? 127 : 255];
  });
  return [two, four, eight];
})();

class Bits {
  private bit = 0;
  constructor(private readonly b: Uint8Array, public at: number, private readonly end: number) {}
  get done() { return this.at >= this.end; }
  read(n: number): number {
    let v = 0;
    while (n--) { v = (v << 1) | (this.at < this.end ? (this.b[this.at] >> (7 - this.bit)) & 1 : 0); if (++this.bit === 8) { this.bit = 0; this.at++; } }
    return v;
  }
  align() { if (this.bit) { this.bit = 0; this.at++; } }
}

/** The next run of one colour, or null at the end of a string. */
function run(r: Bits, bits: number): [number, number] | null {
  const c = r.read(bits);
  if (c) return [1, c];
  if (bits === 2) {
    if (r.read(1)) { const n = r.read(3) + 3; return [n, r.read(2)]; }
    if (r.read(1)) return [1, 0];
    const k = r.read(2);
    if (!k) return null;
    if (k === 1) return [2, 0];
    const n = k === 2 ? r.read(4) + 12 : r.read(8) + 29;
    return [n, r.read(2)];
  }
  if (bits === 4) {
    if (!r.read(1)) { const n = r.read(3); return n ? [n + 2, 0] : null; }
    if (!r.read(1)) { const n = r.read(2) + 4; return [n, r.read(4)]; }
    const k = r.read(2);
    if (k < 2) return [k + 1, 0];
    const n = k === 2 ? r.read(4) + 9 : r.read(8) + 25;
    return [n, r.read(4)];
  }
  if (!r.read(1)) { const n = r.read(7); return n ? [n, 0] : null; }
  const n = r.read(7);
  return [n, r.read(8)];
}

export class Pictures {
  private regions = new Map<number, Region>();
  private cluts = new Map<number, Clut>();
  private shown: { id: number; x: number; y: number }[] = [];
  private seconds = 0;
  private size = { width: 720, height: 576, x: 0, y: 0 };

  /** `extra` is the page that several languages share. */
  constructor(private readonly page: number, private readonly extra: number) {}

  /** What to show now, or nothing when these bytes finish no picture. */
  feed(b: Uint8Array): PictureScreen | undefined {
    let at = b[0] === 0x20 ? 2 : 0, ours = false;
    for (; at + 6 <= b.length && b[at] === 0x0f; ) {
      const type = b[at + 1], page = (b[at + 2] << 8) | b[at + 3], from = at + 6, end = from + ((b[at + 4] << 8) | b[at + 5]);
      if (end > b.length) break;
      at = end;
      if (page !== this.page && page !== this.extra) continue;
      const s = b.subarray(from, end);
      if (type === 0x14) this.display(s);
      else if (type === 0x10) { if (page === this.page && s.length >= 2) { this.compose(s); ours = true; } }
      else if (type === 0x11) this.region(s);
      else if (type === 0x12) this.colours(s);
      else if (type === 0x13) this.object(s);
    }
    return ours ? this.screen() : undefined;
  }

  private display(s: Uint8Array): void {
    if (s.length < 5) return;
    const word = (i: number) => (s[i] << 8) | s[i + 1], window = s[0] & 8 && s.length >= 13;
    this.size = { width: Math.min(4096, word(1) + 1), height: Math.min(4096, word(3) + 1), x: window ? word(5) : 0, y: window ? word(9) : 0 };
  }

  private compose(s: Uint8Array): void {
    this.seconds = s[0];
    if ((s[1] >> 2) & 3) { this.regions.clear(); this.cluts.clear(); } // everything is sent again from here
    this.shown = [];
    for (let i = 2; i + 6 <= s.length && this.shown.length < MOST_ITEMS; i += 6) this.shown.push({ id: s[i], x: (s[i + 2] << 8) | s[i + 3], y: (s[i + 4] << 8) | s[i + 5] });
  }

  private region(s: Uint8Array): void {
    if (s.length < 10) return;
    const id = s[0], w = (s[2] << 8) | s[3], h = (s[4] << 8) | s[5], depth = 1 << ((s[6] >> 2) & 7);
    if (!w || !h || (depth !== 2 && depth !== 4 && depth !== 8)) return;
    let r = this.regions.get(id);
    if (!r || r.w !== w || r.h !== h || r.depth !== depth) {
      this.regions.delete(id);
      let used = 0;
      this.regions.forEach((v) => { used += v.pixels.length; });
      if (used + w * h > MOST_PIXELS) return;
      this.regions.set(id, (r = { w, h, depth, clut: 0, pixels: new Uint8Array(w * h), objects: [] }));
    }
    r.clut = s[7];
    if (s[1] & 8) r.pixels.fill(depth === 8 ? s[8] : depth === 4 ? s[9] >> 4 : (s[9] >> 2) & 3);
    r.objects = [];
    for (let i = 10; i + 6 <= s.length && r.objects.length < 256; ) {
      const type = s[i + 2] >> 6;
      r.objects.push({ id: (s[i] << 8) | s[i + 1], x: ((s[i + 2] & 15) << 8) | s[i + 3], y: ((s[i + 4] & 15) << 8) | s[i + 5] });
      i += type === 1 || type === 2 ? 8 : 6;
    }
  }

  private colours(s: Uint8Array): void {
    if (s.length < 2) return;
    let clut = this.cluts.get(s[0]);
    if (!clut) this.cluts.set(s[0], (clut = standard.map((c) => c.slice())));
    for (let i = 2; i + 4 <= s.length; ) {
      const id = s[i], flags = s[i + 1], full = flags & 1;
      if (full && i + 6 > s.length) return;
      const v = (s[i + 2] << 8) | s[i + 3];
      const [y, cr, cb, clear] = full ? [s[i + 2], s[i + 3], s[i + 4], s[i + 5]] : [(v >> 10) << 2, ((v >> 6) & 15) << 4, ((v >> 2) & 15) << 4, (v & 3) << 6];
      i += full ? 6 : 4;
      const l = 1.164 * (y - 16), rgba = y ? [l + 1.596 * (cr - 128), l - 0.813 * (cr - 128) - 0.392 * (cb - 128), l + 2.017 * (cb - 128), 255 - clear] : [0, 0, 0, 0];
      [0x80, 0x40, 0x20].forEach((bit, k) => { if (flags & bit && id * 4 < clut![k].length) clut![k].set(rgba, id * 4); });
    }
  }

  private object(s: Uint8Array): void {
    if (s.length < 7 || (s[2] >> 2) & 3) return; // text instead of a picture: nobody sends it
    const id = (s[0] << 8) | s[1], top = (s[3] << 8) | s[4], bottom = (s[5] << 8) | s[6], keep = !!(s[2] & 2);
    if (7 + top + bottom > s.length) return;
    this.regions.forEach((r) => r.objects.forEach((o) => {
      if (o.id !== id) return;
      this.lines(s, 7, 7 + top, r, o.x, o.y, keep);
      if (bottom) this.lines(s, 7 + top, 7 + top + bottom, r, o.x, o.y + 1, keep);
      else this.lines(s, 7, 7 + top, r, o.x, o.y + 1, keep);
    }));
  }

  /** Every other line of a picture. `keep` leaves colour 1 as it was. */
  private lines(s: Uint8Array, at: number, end: number, r: Region, left: number, y: number, keep: boolean): void {
    let x = left, to4 = [0, 7, 8, 15], to8 = [0, 0x77, 0x88, 0xff], wide = Array.from({ length: 16 }, (_, i) => i * 0x11);
    while (at < end) {
      const type = s[at++];
      if (type === 0xf0) { x = left; y += 2; continue; }
      if (type === 0x20) { to4 = [s[at] >> 4, s[at] & 15, s[at + 1] >> 4, s[at + 1] & 15]; at += 2; continue; }
      if (type === 0x21) { to8 = Array.from(s.subarray(at, at + 4)); at += 4; continue; }
      if (type === 0x22) { wide = Array.from(s.subarray(at, at + 16)); at += 16; continue; }
      const bits = type === 0x10 ? 2 : type === 0x11 ? 4 : type === 0x12 ? 8 : 0;
      if (!bits || bits > r.depth) return;
      const map = bits === r.depth ? null : r.depth === 4 ? to4 : bits === 2 ? to8 : wide, read = new Bits(s, at, end);
      for (let one = run(read, bits); one && !read.done; one = run(read, bits)) {
        const [n, c] = one;
        if (y < r.h && !(keep && c === 1)) r.pixels.fill(map ? map[c] ?? 0 : c, Math.min(r.w, x) + y * r.w, Math.min(r.w, x + n) + y * r.w);
        x += n;
      }
      read.align();
      at = read.at;
    }
  }

  private screen(): PictureScreen {
    const items: PictureScreen["items"] = [];
    for (const { id, x, y } of this.shown) {
      const r = this.regions.get(id);
      if (!r) continue;
      const colours = (this.cluts.get(r.clut) ?? standard)[r.depth === 2 ? 0 : r.depth === 4 ? 1 : 2], rgba = new Uint8ClampedArray(r.pixels.length * 4);
      r.pixels.forEach((c, i) => { rgba[i * 4] = colours[c * 4]; rgba[i * 4 + 1] = colours[c * 4 + 1]; rgba[i * 4 + 2] = colours[c * 4 + 2]; rgba[i * 4 + 3] = colours[c * 4 + 3]; });
      items.push({ x: x + this.size.x, y: y + this.size.y, w: r.w, h: r.h, rgba });
    }
    return { kind: "pictures", width: this.size.width, height: this.size.height, seconds: this.seconds, items };
  }
}
