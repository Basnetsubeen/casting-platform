import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from "node:fs";
import path from "node:path";

type Piece = { start: number; ms: number; join: boolean; bytes: number };
type Words = { start: number; tracks: unknown[]; units: unknown[] };
type Station = { pieces: Piece[]; bytes: number; last: number; open: (Piece & { file: string; words: Words | null }) | null; join: boolean };
const PIECE = /^(\d{13})-(\d{1,6})-([cj])\.ts$/;
const wordsOf = (name: string) => name.replace(/ts$/, "json");
const PIECE_MS = 10_000, SLIP_MS = 3000, GIB = 1024 ** 3;
const nameOf = (p: Piece) => `${p.start}-${p.ms}-${p.join ? "j" : "c"}.ts`;

/**
 * Earlier programmes on disk. Everything about a piece is in its file name, so a restart or a power cut
 * loses at most the piece being written.
 */
export class Recorder {
  private stations = new Map<string, Station>();
  private hours = 0;
  private maxBytes = 0;
  private wanted = new Set<string>();
  private readonly now: () => number;
  private readonly disk: () => { free: number; size: number };

  constructor(private readonly root: string, opts: { now?: () => number; disk?: () => { free: number; size: number } } = {}) {
    this.now = opts.now ?? Date.now;
    this.disk = opts.disk ?? (() => { const f = statfsSync(this.root); return { free: f.bavail * f.bsize, size: f.blocks * f.bsize }; });
    mkdirSync(root, { recursive: true });
    for (const id of readdirSync(root)) {
      const dir = path.join(root, id), pieces: Piece[] = [];
      if (!statSync(dir).isDirectory()) continue;
      for (const file of readdirSync(dir)) {
        const m = PIECE.exec(file);
        if (m) pieces.push({ start: Number(m[1]), ms: Number(m[2]), join: m[3] === "j", bytes: [file, wordsOf(file)].reduce((n, f) => n + (statSync(path.join(dir, f), { throwIfNoEntry: false })?.size ?? 0), 0) });
        // The subtitles of a piece have its name. Without the piece they are of no use.
        else if (!PIECE.test(file.replace(/json$/, "ts")) || !existsSync(path.join(dir, file.replace(/json$/, "ts")))) rmSync(path.join(dir, file), { force: true });
      }
      pieces.sort((a, b) => a.start - b.start);
      this.stations.set(id, { pieces, bytes: pieces.reduce((n, p) => n + p.bytes, 0), last: -1, open: null, join: true });
    }
  }

  /** Zero hours means the hotel turned it off, so nothing is kept. A channel that is no longer wanted runs out by itself. */
  configure(hours: number, maxBytes: number, wanted: string[]): void {
    this.hours = hours;
    this.maxBytes = maxBytes;
    this.wanted = new Set(hours ? wanted : []);
    this.prune();
  }
  wants(id: string): boolean { return this.wanted.has(id); }

  /** Adds the new segments of a channel's playlist. */
  take(id: string, dir: string, text: string): void {
    if (!this.wanted.has(id)) return;
    let s = this.stations.get(id);
    if (!s) this.stations.set(id, (s = { pieces: [], bytes: 0, last: -1, open: null, join: true }));
    const listed = [...text.matchAll(/^(#EXT-X-DISCONTINUITY\r?\n)?#EXTINF:([\d.]+),[^\n]*\nseg(\d{1,9})\.ts\r?$/gm)]
      .map((m) => ({ join: !!m[1], ms: Math.round(Number(m[2]) * 1000), number: Number(m[3]) }));
    // The channel started again and counts from zero.
    if (listed.length && listed.at(-1)!.number < s.last) { s.last = -1; s.join = true; }
    const fresh = listed.filter((v) => v.number > s.last);
    let at = this.now() - fresh.reduce((n, v) => n + v.ms, 0);
    for (const v of fresh) {
      let data: Buffer;
      try { data = readFileSync(path.join(dir, `seg${v.number}.ts`)); } catch { s.join = true; at += v.ms; continue; }
      const join = s.join || v.join || (s.last >= 0 && v.number !== s.last + 1);
      if (join) this.close(id, s);
      if (!s.open) {
        const before = s.pieces.at(-1), end = before ? before.start + before.ms : 0;
        // One clock for a run of pieces, so their times don't drift apart. Never earlier than what is already there.
        const start = !join && Math.abs(end - at) < SLIP_MS ? end : Math.max(at, end);
        mkdirSync(path.join(this.root, id), { recursive: true });
        s.open = { start, ms: 0, join, bytes: 0, file: path.join(this.root, id, "open"), words: null };
        rmSync(s.open.file, { force: true });
      }
      appendFileSync(s.open.file, data);
      try {
        const words = JSON.parse(readFileSync(path.join(dir, `seg${v.number}.json`), "utf8")) as Words;
        if (s.open.words) s.open.words.units.push(...words.units); else s.open.words = words;
      } catch { /* no subtitles */ }
      s.open.ms += v.ms;
      s.open.bytes += data.length;
      s.last = v.number;
      s.join = false;
      at += v.ms;
      if (s.open.ms >= PIECE_MS) this.close(id, s);
    }
    this.prune();
  }

  private close(id: string, s: Station): void {
    if (!s.open) return;
    const { file, words, ...piece } = s.open;
    s.open = null;
    // Written first: a piece never stands there without its subtitles.
    if (words?.units.length) { const text = JSON.stringify(words); piece.bytes += Buffer.byteLength(text); writeFileSync(path.join(this.root, id, wordsOf(nameOf(piece))), text); }
    renameSync(file, path.join(this.root, id, nameOf(piece)));
    s.pieces.push(piece);
    s.bytes += piece.bytes;
  }

  private shift(id: string, s: Station): void {
    const p = s.pieces.shift()!;
    s.bytes -= p.bytes;
    for (const name of [nameOf(p), wordsOf(nameOf(p))]) rmSync(path.join(this.root, id, name), { force: true });
  }

  /** Old pieces go first. The hotel's own data shares this disk, so a tenth of it, and 10 GB, always stays free. */
  private prune(): void {
    const oldest = this.now() - this.hours * 3_600_000;
    for (const [id, s] of this.stations) while (s.pieces.length && s.pieces[0].start + s.pieces[0].ms <= oldest) this.shift(id, s);
    let total = [...this.stations.values()].reduce((n, s) => n + s.bytes, 0), { free, size } = this.disk();
    while (total > this.maxBytes || free < Math.max(10 * GIB, size * 0.1)) {
      const [id, s] = [...this.stations].filter(([, v]) => v.pieces.length).sort((a, b) => a[1].pieces[0].start - b[1].pieces[0].start)[0] ?? [];
      if (!s) return;
      const bytes = s.pieces[0].bytes;
      this.shift(id!, s);
      total -= bytes;
      free += bytes;
    }
  }

  /** One programme. It can still be on the air, and then the list keeps growing. */
  playlist(id: string, from: number, to: number): string | null {
    const s = this.stations.get(id), shown = s?.pieces.filter((p) => p.start + p.ms > from && p.start < to) ?? [];
    if (!shown.length) return null;
    const last = shown.at(-1)!, done = last.start + last.ms >= to || this.now() > to + 60_000 || !this.wanted.has(id);
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3", `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...shown.map((p) => p.ms)) / 1000)}`, "#EXT-X-MEDIA-SEQUENCE:0", `#EXT-X-PLAYLIST-TYPE:${done ? "VOD" : "EVENT"}`, "#EXT-X-START:TIME-OFFSET=0"];
    let end = shown[0].start;
    shown.forEach((p, i) => {
      if (i && (p.join || p.start - end > SLIP_MS)) lines.push("#EXT-X-DISCONTINUITY");
      lines.push(`#EXTINF:${(p.ms / 1000).toFixed(3)},`, nameOf(p));
      end = p.start + p.ms;
    });
    return lines.join("\n") + (done ? "\n#EXT-X-ENDLIST\n" : "\n");
  }

  file(id: string, name: string): string | null {
    const p = PIECE.test(name.replace(/json$/, "ts")) ? path.join(this.root, id, name) : null;
    return p && existsSync(p) ? p : null;
  }

  status(): { hours: number; bytes: number; maxBytes: number; free: number; channels: { id: string; from: number; to: number; bytes: number }[] } {
    return { hours: this.hours, bytes: [...this.stations.values()].reduce((n, s) => n + s.bytes, 0), maxBytes: this.maxBytes, free: this.disk().free,
      channels: [...this.stations].flatMap(([id, s]) => (s.pieces.length ? [{ id, from: s.pieces[0].start, to: s.pieces.at(-1)!.start + s.pieces.at(-1)!.ms, bytes: s.bytes }] : [])) };
  }
}
