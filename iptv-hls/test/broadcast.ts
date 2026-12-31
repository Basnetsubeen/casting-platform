import { Transform } from "node:stream";
import { crc32 } from "../src/sound.js";

/** Subtitles as a broadcaster sends them, added to a TV stream from FFmpeg. Teletext from ETSI EN 300 706, pictures from EN 300 743. */
export type Added = { pid: number; descriptor: Buffer; /** What to send from this moment, in 90 kHz ticks. */ at(pts: number): Buffer[] };

const flip = (b: number) => Number.parseInt(b.toString(2).padStart(8, "0").split("").reverse().join(""), 2);
const HAMMING = [0x15, 0x02, 0x49, 0x5e, 0x64, 0x73, 0x38, 0x2f, 0xd0, 0xc7, 0x8c, 0x9b, 0xa1, 0xb6, 0xfd, 0xea];
const parity = (c: number) => { let n = 0; for (let i = 0; i < 7; i++) n += (c >> i) & 1; return n % 2 ? c & 0x7f : (c & 0x7f) | 0x80; };
const line = (magazine: number, row: number, data: number[]) =>
  Buffer.from([0x03, 0x2c, 0xe7, 0xe4, ...[HAMMING[(magazine & 7) | ((row & 1) << 3)], HAMMING[row >> 1], ...data].map(flip)]);
const words = (text: string, length: number) => [...text.padEnd(length)].map((c) => parity(c.charCodeAt(0)));

/** One page, for example 0x888. `national` picks the letters: 0 English, 1 German, 2 Swedish, 3 Italian, 4 French, 5 Spanish, 6 Czech. An empty list takes the words off the screen. */
export function teletextPage(page: number, rows: { row: number; text: string }[], national = 0): Buffer {
  const magazine = page >> 8, header = (p: number, flags: number[]) => line(magazine, 0, [HAMMING[p & 15], HAMMING[(p >> 4) & 15], ...flags.map((n) => HAMMING[n]), ...words("", 32)]);
  const units = [header(page, [0, 8, 0, 8, 0, [0, 8, 4, 12, 2, 10, 6][national]]), ...rows.map(({ row, text }) => line(magazine, row, words("\r\x0b\x0b" + text + "\x0a\x0a", 40))), header(0xff, [0, 0, 0, 0, 0, 0])];
  const stuffing = Buffer.concat([Buffer.from([0xff, 0x2c]), Buffer.alloc(44, 0xff)]);
  while ((units.length + 1) % 4) units.push(stuffing); // 45 header bytes and 46 for each unit fill whole packets
  return Buffer.concat([Buffer.from([0x10]), ...units]);
}
export const teletextDescriptor = (language: string, page: number, type = 2) => Buffer.from([0x56, 5, ...Buffer.from(language), (type << 3) | ((page >> 8) & 7), page & 0xff]);
export const pictureDescriptor = (language: string, page = 1, type = 0x10) => Buffer.from([0x59, 8, ...Buffer.from(language), type, page >> 8, page & 255, page >> 8, page & 255]);

function pes(payload: Buffer, pts: number): Buffer {
  const teletext = payload[0] === 0x10, head = Buffer.alloc(teletext ? 45 : 14, 0xff);
  Buffer.from([0, 0, 1, 0xbd, 0, 0, 0x84, 0x80, head.length - 9]).copy(head);
  head.writeUInt16BE(head.length - 6 + payload.length, 4);
  const p = BigInt(Math.round(pts)) & 0x1ffffffffn, n = (shift: bigint, mask: bigint) => Number((p >> shift) & mask);
  Buffer.from([0x21 | (n(30n, 7n) << 1), n(22n, 255n), 1 | (n(15n, 127n) << 1), n(7n, 255n), 1 | (n(0n, 127n) << 1)]).copy(head, 9);
  return Buffer.concat([head, payload]);
}

/** Puts the streams in the programme table and sends each at its moment, next to the picture. */
export function broadcast(added: Added[]): Transform {
  const counters = new Map<number, number>();
  let rest = Buffer.alloc(0);
  const waiting: { due: number; pid: number; data: Buffer }[] = [];
  const packets = (pid: number, data: Buffer) => {
    const out: Buffer[] = [];
    for (let at = 0; at < data.length; ) {
      const n = Math.min(184, data.length - at), pad = 184 - n, count = counters.get(pid) ?? 0, p = Buffer.alloc(188, 0xff);
      counters.set(pid, (count + 1) & 15);
      p.set([0x47, (at ? 0 : 0x40) | (pid >> 8), pid & 255, (pad ? 0x30 : 0x10) | count]);
      if (pad) p[4] = pad - 1;
      if (pad > 1) p[5] = 0;
      data.copy(p, 188 - n, at, at + n);
      out.push(p);
      at += n;
    }
    return out;
  };
  const table = (packet: Buffer) => {
    const start = 5 + packet[4], end = start + 3 + (packet.readUInt16BE(start + 1) & 0xfff) - 4;
    const rows = added.map(({ pid, descriptor }) => Buffer.concat([Buffer.from([6, 0xe0 | (pid >> 8), pid & 255, 0xf0, descriptor.length]), descriptor]));
    const section = Buffer.concat([packet.subarray(start, end), ...rows, Buffer.alloc(4)]);
    section.writeUInt16BE((section.readUInt16BE(1) & 0xf000) | (section.length - 3), 1);
    section.writeUInt32BE(crc32(section.subarray(0, -4)), section.length - 4);
    const out = Buffer.alloc(188, 0xff);
    packet.copy(out, 0, 0, start);
    section.copy(out, start);
    return out;
  };
  return new Transform({ transform(chunk: Buffer, _e, done) {
    const data = Buffer.concat([rest, chunk]), end = data.length - (data.length % 188), out: Buffer[] = [];
    for (let i = 0; i < end; i += 188) {
      const p = data.subarray(i, i + 188), pid = p.readUInt16BE(1) & 0x1fff;
      out.push(pid === 0x1000 && p[1] & 0x40 ? table(p) : p);
      const at = 4 + (p[3] & 0x20 ? 1 + p[4] : 0);
      // Sent just before it is due by the stream's own clock, as a broadcaster does.
      if (pid === 0x100 && p[3] & 0x20 && p[4] > 6 && p[5] & 0x10) {
        const clock = p.readUInt32BE(6) * 2 + (p[10] >> 7);
        while (waiting.length && waiting[0].due - 5400 <= clock) { const w = waiting.shift()!; out.push(...packets(w.pid, w.data)); }
      }
      if (pid !== 0x100 || !(p[1] & 0x40) || !(p[at + 7] & 0x80)) continue;
      const t = p.subarray(at + 9), pts = ((t[0] >> 1) & 7) * 2 ** 30 + (t[1] << 22) + ((t[2] >> 1) << 15) + (t[3] << 7) + (t[4] >> 1);
      for (const a of added) for (const unit of a.at(pts)) waiting.push({ due: pts, pid: a.pid, data: pes(unit, pts) });
    }
    rest = Buffer.from(data.subarray(end));
    done(null, Buffer.concat(out));
  } });
}
