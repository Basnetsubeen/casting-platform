import { Transform } from "node:stream";

/** A name for each sound track, in the order of the stream. backend/src/iptv/sound.ts names them the same way (separate package, so copied). */
export function soundIds(languages: string[]): string[] {
  const used = new Map<string, number>();
  return languages.map((language) => {
    const n = (used.get(language) ?? 0) + 1;
    used.set(language, n);
    return n > 1 ? `${language}-${n}` : language;
  });
}

export function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte << 24;
    for (let i = 0; i < 8; i++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
  }
  return crc >>> 0;
}

/**
 * Leaves one sound track in the TV stream FFmpeg wrote, so every guest hears their own language from one conversion, and
 * a player that can't choose has nothing to choose. An unknown name gives the first track. Anything unexpected passes untouched.
 */
export function oneSound(want?: string): Transform {
  let rest = Buffer.alloc(0), pmtPid = -1;
  const drop = new Set<number>();

  /** The same table without the other tracks, or null when there is nothing to leave out. */
  const table = (packet: Buffer): Buffer | null => {
    const start = 5 + packet[4], end = start + 3 + (packet.readUInt16BE(start + 1) & 0x0fff) - 4;
    if (packet[3] & 0x20 || start > 180 || packet[start] !== 2 || end > 184) return null; // FFmpeg's fits in one packet
    let at = start + 12 + (packet.readUInt16BE(start + 10) & 0x0fff);
    const head = packet.subarray(start, at), rows: { bytes: Buffer; pid: number; language: string | null }[] = [];
    while (at + 5 <= end) {
      const next = at + 5 + (packet.readUInt16BE(at + 3) & 0x0fff);
      let language = packet[at] === 0x0f ? "und" : null; // the sound is always AAC here
      if (next > end) return null;
      for (let d = at + 5; language && d + 2 <= next; d += 2 + packet[d + 1]) if (packet[d] === 0x0a && packet[d + 1] >= 4) {
        const code = packet.toString("latin1", d + 2, d + 5).toLowerCase();
        if (/^[a-z]{3}$/.test(code)) language = code;
      }
      rows.push({ bytes: packet.subarray(at, next), pid: packet.readUInt16BE(at + 1) & 0x1fff, language });
      at = next;
    }
    const sounds = rows.filter((r) => r.language), clock = packet.readUInt16BE(start + 8) & 0x1fff;
    drop.clear();
    if (sounds.length < 2) return null;
    const keep = sounds[Math.max(0, soundIds(sounds.map((r) => r.language!)).indexOf(want ?? ""))];
    for (const r of sounds) if (r !== keep && r.pid !== clock) drop.add(r.pid);
    const section = Buffer.concat([head, ...rows.filter((r) => !drop.has(r.pid)).map((r) => r.bytes), Buffer.alloc(4)]);
    section.writeUInt16BE((section.readUInt16BE(1) & 0xf000) | (section.length - 3), 1);
    section.writeUInt32BE(crc32(section.subarray(0, -4)), section.length - 4);
    const out = Buffer.alloc(188, 0xff);
    packet.copy(out, 0, 0, start);
    section.copy(out, start);
    return out;
  };

  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const data = rest.length ? Buffer.concat([rest, chunk]) : chunk, end = data.length - (data.length % 188), parts: Buffer[] = [];
      let from = 0;
      for (let at = 0; at < end; at += 188) {
        const pid = data.readUInt16BE(at + 1) & 0x1fff;
        if (data[at] !== 0x47) break; // not a TV stream
        let instead: Buffer | null = null;
        if (pid === 0 && data[at + 1] & 0x40) pmtPid = data.readUInt16BE(at + 5 + data[at + 4] + 10) & 0x1fff;
        else if (pid === pmtPid && data[at + 1] & 0x40) instead = table(data.subarray(at, at + 188));
        if (!instead && !drop.has(pid)) continue;
        parts.push(data.subarray(from, at), ...(instead ? [instead] : []));
        from = at + 188;
      }
      parts.push(data.subarray(from, end));
      rest = Buffer.from(data.subarray(end));
      done(null, Buffer.concat(parts));
    },
    flush(done) { done(null, rest); },
  });
}
