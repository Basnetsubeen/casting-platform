// Byte range of the TS packets inside a datagram, skipping the RTP header (CSRCs, extension) and padding; null if malformed.
export function tsRange(buf: Buffer, rtp: boolean): [number, number] | null {
  let off = 0;
  let end = buf.length;
  if (rtp) {
    if (buf.length < 12 || buf[0] >> 6 !== 2) return null;
    off = 12 + 4 * (buf[0] & 0x0f);
    if (buf[0] & 0x10) {
      if (buf.length < off + 4) return null;
      off += 4 + 4 * buf.readUInt16BE(off + 2);
    }
    if (buf[0] & 0x20) { // padding: the last byte counts the bytes to drop, itself included
      const pad = buf[buf.length - 1];
      if (pad === 0) return null;
      end -= pad;
    }
  }
  if (end - off < 188 || (end - off) % 188 !== 0) return null;
  for (let i = off; i < end; i += 188) if (buf[i] !== 0x47) return null;
  return [off, end];
}

// True when the datagram carries MPEG-TS: sync byte 0x47 at the payload start and every 188 bytes.
export function hasTsPacket(buf: Buffer, rtp: boolean): boolean {
  return tsRange(buf, rtp) !== null;
}

export type Video = "h264" | "h265" | "mpeg2" | "other" | "none";
export type Audio = "aac" | "mp2" | "ac3" | "eac3" | "other";

const VIDEO: Record<number, Video> = { 0x01: "mpeg2", 0x02: "mpeg2", 0x10: "other", 0x1b: "h264", 0x24: "h265" };
const AUDIO: Record<number, Audio> = { 0x03: "mp2", 0x04: "mp2", 0x0f: "aac", 0x11: "aac", 0x81: "ac3", 0x87: "eac3" };

/** A sound track that sent data. `described` is a commentary for guests who can't see the picture. */
export type Track = { pid: number; language: string; described: boolean };

/** Subtitles as announced. They can be silent for hours, so nobody waits to see them. `deaf` also describes sounds. */
export type Subtitle = { pid: number; language: string; kind: "teletext" | "dvb"; /** 0x888, or the page of a picture. */ page: number; /** The page that languages share. */ extra: number; deaf: boolean };

// Learns the first program's video/audio codecs from its PAT and PMT. No CRC check: a bad section just yields a wrong guess.
export class FormatReader {
  private pmtPid = -1;
  private bufs = new Map<number, Buffer>();
  private fmt: { video: Video; audio: Audio | null } | null = null;

  private listed: Track[] = [];
  readonly subtitles: Subtitle[] = [];
  private heard = new Set<number>();

  get() { return this.fmt; }
  /** The first four that really send something: one that is only announced would hold the picture back. */
  tracks(): Track[] { return this.listed.filter((t) => this.heard.has(t.pid)).slice(0, 4); }

  push(buf: Buffer, rtp: boolean): void {
    const range = tsRange(buf, rtp);
    if (!range || (this.fmt && this.heard.size === this.listed.length)) return;
    for (let i = range[0]; i < range[1]; i += 188) {
      const pid = ((buf[i + 1] & 0x1f) << 8) | buf[i + 2];
      if (this.fmt) { if (this.listed.some((t) => t.pid === pid) && buf[i + 3] & 0x10) this.heard.add(pid); continue; }
      if (pid !== 0 && pid !== this.pmtPid) continue;
      if (!(buf[i + 3] & 0x10)) continue; // no payload
      let off = i + 4;
      if (buf[i + 3] & 0x20) off += 1 + buf[i + 4]; // adaptation field
      if (off >= i + 188) continue;
      let chunk = buf.subarray(off, i + 188);
      if (buf[i + 1] & 0x40) { // a section starts here, after the pointer field
        chunk = chunk.subarray(1 + chunk[0]);
        this.bufs.set(pid, chunk);
      } else if (this.bufs.has(pid)) {
        this.bufs.set(pid, Buffer.concat([this.bufs.get(pid)!, chunk]));
      } else continue;
      const sec = this.bufs.get(pid)!;
      if (sec.length < 3) continue;
      const total = 3 + (((sec[1] & 0x0f) << 8) | sec[2]);
      if (sec.length < total) continue;
      this.bufs.delete(pid);
      if (pid === 0 && sec[0] === 0) this.pat(sec.subarray(0, total));
      else if (pid === this.pmtPid && sec[0] === 2) this.pmt(sec.subarray(0, total));
    }
  }

  private pat(sec: Buffer): void {
    for (let o = 8; o + 4 <= sec.length - 4; o += 4) {
      if (sec.readUInt16BE(o) !== 0) { this.pmtPid = sec.readUInt16BE(o + 2) & 0x1fff; return; }
    }
  }

  /** One description of a stream: teletext (0x56) or subtitles as pictures (0x59). Each can name several languages. */
  private words(pid: number, tag: number, d: Buffer): void {
    const size = tag === 0x56 ? 5 : tag === 0x59 ? 8 : 0;
    for (let i = 0; size && i + size <= d.length && this.subtitles.length < 16; i += size) {
      const language = d.toString("latin1", i, i + 3).toLowerCase(), type = tag === 0x56 ? d[i + 3] >> 3 : d[i + 3];
      if (!/^[a-z]{3}$/.test(language)) continue;
      if (tag === 0x56 && (type === 2 || type === 5)) this.subtitles.push({ pid, language, kind: "teletext", page: ((d[i + 3] & 7 || 8) << 8) | d[i + 4], extra: 0, deaf: type === 5 });
      else if (tag === 0x59 && ((type >= 0x10 && type <= 0x14) || (type >= 0x20 && type <= 0x24)))
        this.subtitles.push({ pid, language, kind: "dvb", page: d.readUInt16BE(i + 4), extra: d.readUInt16BE(i + 6), deaf: type >= 0x20 });
    }
  }

  private pmt(sec: Buffer): void {
    if (sec.length < 16) return;
    let video: Video = "none";
    let audio: Audio | null = null;
    let seenVideo = false;
    let fallback = false; // a private stream that isn't a known non-audio kind
    let o = 12 + (sec.readUInt16BE(10) & 0x0fff);
    while (o + 5 <= sec.length - 4) {
      const type = sec[o];
      const end = o + 5 + (sec.readUInt16BE(o + 3) & 0x0fff);
      if (end > sec.length - 4) break;
      let sound = type in AUDIO, language = "und", described = false;
      for (let d = o + 5; d + 2 <= end; d += 2 + sec[d + 1]) {
        if (sec[d] === 0x6a || sec[d] === 0x7a) sound = true;
        else if (sec[d] === 0x0a && sec[d + 1] >= 4 && d + 6 <= end) {
          const code = sec.toString("latin1", d + 2, d + 5).toLowerCase();
          if (/^[a-z]{3}$/.test(code)) language = code;
          described = sec[d + 5] === 3;
        }
      }
      for (let d = o + 5; type === 0x06 && d + 2 <= end; d += 2 + sec[d + 1]) this.words(sec.readUInt16BE(o + 1) & 0x1fff, sec[d], sec.subarray(d + 2, Math.min(end, d + 2 + sec[d + 1])));
      if (sound) this.listed.push({ pid: sec.readUInt16BE(o + 1) & 0x1fff, language, described });
      if (type in VIDEO && !seenVideo) { video = VIDEO[type]; seenVideo = true; }
      else if (type in AUDIO && !audio) audio = AUDIO[type];
      else if (type === 0x06 && !audio) {
        let kind: Audio | null = null;
        let other = true;
        for (let d = o + 5; d + 2 <= end; d += 2 + sec[d + 1]) {
          if (sec[d] === 0x6a) kind = "ac3";
          else if (sec[d] === 0x7a) kind = "eac3";
          else if (sec[d] === 0x56 || sec[d] === 0x59) other = false; // teletext / subtitles
        }
        if (kind) audio = kind;
        else if (other) fallback = true;
      }
      o = end;
    }
    this.fmt = { video, audio: audio ?? (fallback ? "other" : null) };
  }
}
