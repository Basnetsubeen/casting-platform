import { open, type FileHandle } from "node:fs/promises";

export type Kind = "IMAGE" | "VIDEO" | "AUDIO" | "PDF";
export type Check =
  | { ok: true; kind: Kind; mime: string; ext: string; warnings: string[] }
  | { ok: false; message: string };

export const UNSUPPORTED = "This file type isn't supported. Upload MP4 (H.264) video, MP3 or AAC audio, JPEG, PNG or WebP images, or PDF.";
export const NOT_H264 = "This video isn't H.264. Export it as MP4 (H.264, AAC) and upload again.";
export const DAMAGED = "This file is incomplete or damaged. Upload it again.";
export const STUTTER_WARNING = "This may stutter on some TVs — export at 1080p with 'fast start' for best results.";

const good = (kind: Kind, mime: string, ext: string, warnings: string[] = []): Check => ({ ok: true, kind, mime, ext, warnings });
const bad = (message: string): Check => ({ ok: false, message });

class Damaged extends Error {}

async function readAt(fh: FileHandle, pos: number, len: number): Promise<Buffer> {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  if (bytesRead < len) throw new Damaged();
  return buf;
}

type Box = { type: string; data: number; end: number };

const MAX_BOXES = 100_000;
type Budget = { left: number };

// Lazily yields the boxes in [start, end); a box running past its parent (or the file) is damaged. size 0 = to the end.
async function* boxes(fh: FileHandle, start: number, end: number, budget: Budget): AsyncGenerator<Box> {
  let pos = start;
  while (pos < end) {
    if (--budget.left < 0) throw new Damaged();
    const head = await readAt(fh, pos, 8);
    let size = head.readUInt32BE(0);
    let hdr = 8;
    if (size === 1) {
      size = Number((await readAt(fh, pos + 8, 8)).readBigUInt64BE(0));
      hdr = 16;
    } else if (size === 0) size = end - pos;
    if (size < hdr || pos + size > end) throw new Damaged();
    yield { type: head.toString("latin1", 4, 8), data: pos + hdr, end: pos + size };
    pos += size;
  }
}

async function child(fh: FileHandle, b: Box, type: string, budget: Budget) {
  for await (const c of boxes(fh, b.data, b.end, budget)) if (c.type === type) return c;
}

type Track = { handler: string; codec: string; width: number; height: number };

async function readTrack(fh: FileHandle, trak: Box, budget: Budget): Promise<Track> {
  const tkhd = await child(fh, trak, "tkhd", budget);
  const mdia = await child(fh, trak, "mdia", budget);
  const hdlr = mdia && (await child(fh, mdia, "hdlr", budget));
  const minf = mdia && (await child(fh, mdia, "minf", budget));
  const stbl = minf && (await child(fh, minf, "stbl", budget));
  const stsd = stbl && (await child(fh, stbl, "stsd", budget));
  const t: Track = { handler: "", codec: "", width: 0, height: 0 };
  if (hdlr) t.handler = (await readAt(fh, hdlr.data + 8, 4)).toString("latin1");
  if (stsd) t.codec = (await readAt(fh, stsd.data + 12, 4)).toString("latin1");
  if (tkhd) {
    const v1 = (await readAt(fh, tkhd.data, 1))[0] === 1;
    const wh = await readAt(fh, tkhd.data + (v1 ? 88 : 76), 8);
    t.width = wh.readUInt32BE(0) / 65536;
    t.height = wh.readUInt32BE(4) / 65536;
  }
  return t;
}

async function checkIsoBmff(fh: FileHandle, size: number, budget: Budget): Promise<Check> {
  let moov: Box | undefined;
  let mdatFirst = false;
  for await (const b of boxes(fh, 0, size, budget)) {
    if (b.type === "mdat") mdatFirst = true;
    else if (b.type === "moov") { moov = b; break; }
  }
  if (!moov) return bad(DAMAGED);
  const fastStart = !mdatFirst;
  const tracks: Track[] = [];
  for await (const b of boxes(fh, moov.data, moov.end, budget)) if (b.type === "trak") tracks.push(await readTrack(fh, b, budget));
  const vid = tracks.find((t) => t.handler === "vide");
  if (vid) {
    if (vid.codec !== "avc1" && vid.codec !== "avc3") return bad(NOT_H264);
    const big = vid.height > 1080 || vid.width > 1920;
    return good("VIDEO", "video/mp4", "mp4", big || !fastStart ? [STUTTER_WARNING] : []);
  }
  if (tracks.some((t) => t.handler === "soun")) return good("AUDIO", "audio/mp4", "m4a");
  return bad(UNSUPPORTED);
}

export async function checkFile(path: string, maxBoxes = MAX_BOXES): Promise<Check> {
  const fh = await open(path, "r");
  try {
    const { size } = await fh.stat();
    const head = Buffer.alloc(12);
    const { bytesRead } = await fh.read(head, 0, 12, 0);
    const h = head.subarray(0, bytesRead);
    const is = (s: string, at = 0) => h.toString("latin1", at, at + s.length) === s;

    if (h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return good("IMAGE", "image/jpeg", "jpg");
    if (h.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return good("IMAGE", "image/png", "png");
    if (is("RIFF") && is("WEBP", 8)) return good("IMAGE", "image/webp", "webp");
    if (is("%PDF-")) return good("PDF", "application/pdf", "pdf");
    if (is("ID3")) return good("AUDIO", "audio/mpeg", "mp3");
    if (h[0] === 0xff && (h[1] & 0xf6) === 0xf0) return good("AUDIO", "audio/aac", "aac"); // ADTS: sync, layer 00
    if (h[0] === 0xff && (h[1] & 0xe0) === 0xe0 && ((h[1] >> 3) & 3) !== 1 && ((h[1] >> 1) & 3) !== 0 && h[2] >> 4 !== 15 && ((h[2] >> 2) & 3) !== 3) {
      return good("AUDIO", "audio/mpeg", "mp3");
    }
    if (is("ftyp", 4)) {
      try {
        return await checkIsoBmff(fh, size, { left: maxBoxes });
      } catch (e) {
        if (e instanceof Damaged) return bad(DAMAGED);
        throw e;
      }
    }
    return bad(UNSUPPORTED);
  } finally {
    await fh.close();
  }
}
