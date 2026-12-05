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

// Boxes in [start, end); a box running past its parent (or the file) is damaged. size 0 = to the end.
async function boxes(fh: FileHandle, start: number, end: number): Promise<Box[]> {
  const out: Box[] = [];
  let pos = start;
  while (pos < end) {
    const head = await readAt(fh, pos, 8);
    let size = head.readUInt32BE(0);
    let hdr = 8;
    if (size === 1) {
      size = Number((await readAt(fh, pos + 8, 8)).readBigUInt64BE(0));
      hdr = 16;
    } else if (size === 0) size = end - pos;
    if (size < hdr || pos + size > end) throw new Damaged();
    out.push({ type: head.toString("latin1", 4, 8), data: pos + hdr, end: pos + size });
    pos += size;
  }
  return out;
}

const child = async (fh: FileHandle, b: Box, type: string) => (await boxes(fh, b.data, b.end)).find((c) => c.type === type);

type Track = { handler: string; codec: string; width: number; height: number };

async function readTrack(fh: FileHandle, trak: Box): Promise<Track> {
  const tkhd = await child(fh, trak, "tkhd");
  const mdia = await child(fh, trak, "mdia");
  const hdlr = mdia && (await child(fh, mdia, "hdlr"));
  const minf = mdia && (await child(fh, mdia, "minf"));
  const stbl = minf && (await child(fh, minf, "stbl"));
  const stsd = stbl && (await child(fh, stbl, "stsd"));
  const t: Track = { handler: "", codec: "", width: 0, height: 0 };
  if (hdlr) t.handler = (await readAt(fh, hdlr.data + 8, 4)).toString("latin1");
  if (stsd) t.codec = (await readAt(fh, stsd.data + 12, 4)).toString("latin1");
  if (tkhd) {
    const v1 = (await readAt(fh, tkhd.data, 1))[0] === 1;
    const wh = await readAt(fh, tkhd.data + (v1 ? 80 : 76), 8);
    t.width = wh.readUInt32BE(0) / 65536;
    t.height = wh.readUInt32BE(4) / 65536;
  }
  return t;
}

async function checkIsoBmff(fh: FileHandle, size: number): Promise<Check> {
  const top = await boxes(fh, 0, size);
  const moov = top.find((b) => b.type === "moov");
  if (!moov) return bad(DAMAGED);
  const mdat = top.find((b) => b.type === "mdat");
  const fastStart = !mdat || moov.data < mdat.data;
  const tracks: Track[] = [];
  for (const b of await boxes(fh, moov.data, moov.end)) if (b.type === "trak") tracks.push(await readTrack(fh, b));
  const vid = tracks.find((t) => t.handler === "vide");
  if (vid) {
    if (vid.codec !== "avc1" && vid.codec !== "avc3") return bad(NOT_H264);
    const big = vid.height > 1080 || vid.width > 1920;
    return good("VIDEO", "video/mp4", "mp4", big || !fastStart ? [STUTTER_WARNING] : []);
  }
  if (tracks.some((t) => t.handler === "soun")) return good("AUDIO", "audio/mp4", "m4a");
  return bad(UNSUPPORTED);
}

export async function checkFile(path: string): Promise<Check> {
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
    if (h[0] === 0xff && (h[1] & 0xe0) === 0xe0) {
      // Same frame sync: layer bits 00 mean ADTS (AAC), anything else is MPEG audio.
      return (h[1] >> 1) & 3 ? good("AUDIO", "audio/mpeg", "mp3") : good("AUDIO", "audio/aac", "aac");
    }
    if (is("ftyp", 4)) {
      try {
        return await checkIsoBmff(fh, size);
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
