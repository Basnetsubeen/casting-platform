// The same pages as iptv-hls/test/broadcast.ts (separate package, so copied), without the bytes around them that the appliance takes off.
const flip = (b: number) => { let r = 0; for (let i = 0; i < 8; i++) if (b & (1 << i)) r |= 128 >> i; return r; };
const HAMMING = [0x15, 0x02, 0x49, 0x5e, 0x64, 0x73, 0x38, 0x2f, 0xd0, 0xc7, 0x8c, 0x9b, 0xa1, 0xb6, 0xfd, 0xea];
const parity = (c: number) => { let n = 0; for (let i = 0; i < 7; i++) n += (c >> i) & 1; return n % 2 ? c & 0x7f : (c & 0x7f) | 0x80; };
const line = (magazine: number, row: number, data: number[]) => [0x03, 0x2c, 0xe7, 0xe4, ...[HAMMING[(magazine & 7) | ((row & 1) << 3)], HAMMING[row >> 1], ...data].map(flip)];
const words = (text: string, length: number) => Array.from(text.padEnd(length).slice(0, length), (c) => parity(c.charCodeAt(0)));

export function teletextPage(page: number, rows: { row: number; text: string }[], national = 0): Uint8Array {
  const magazine = page >> 8, flags = [0, 8, 0, 8, 0, [0, 8, 4, 12, 2, 10, 6, 14][national]];
  return Uint8Array.from([...line(magazine, 0, [HAMMING[page & 15], HAMMING[(page >> 4) & 15], ...flags.map((n) => HAMMING[n]), ...words("", 32)]),
    ...rows.flatMap(({ row, text }) => line(magazine, row, words("\r\x0b\x0b" + text + "\x0a\x0a", 40)))]);
}
/** Three bytes that protect 18 bits. Only the places of the bits matter here. */
const triplet = ([address, mode, data]: number[]) => {
  const v = address | (mode << 6) | (data << 11);
  return [((v & 1) << 2) | ((v & 0b1110) << 3), (v >> 4) & 0x7f, (v >> 11) & 0x7f];
};
export const broadcastLines = {
  enhance: (list: number[][]) => (page: number) => {
    const all = [...list, ...Array.from({ length: 13 - list.length }, () => [63, 0x1f, 0x7f])];
    return line(page >> 8, 26, [HAMMING[0], ...all.flatMap(triplet)]);
  },
  splice: (page: Uint8Array, at: number, extra: number[]) => Uint8Array.from([...page.slice(0, at * 46), ...extra, ...page.slice(at * 46)]),
};
