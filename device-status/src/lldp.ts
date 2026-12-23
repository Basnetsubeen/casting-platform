export type Neighbour = { device: string; port: string; description: string };

/** A neighbour chooses these names, and they are printed on a terminal: keep plain characters only. */
const clean = (raw: Buffer) => raw.toString("latin1").replace(/[^\x20-\x7e]/g, "").trim().slice(0, 64);

/** systemd-networkd saves what each switch announces: a 64-bit length, then the raw LLDP frame, repeated. */
export function neighbours(saved: Buffer): Neighbour[] {
  const found: Neighbour[] = [];
  for (let at = 0; at + 8 <= saved.length && found.length < 8;) {
    const size = Number(saved.readBigUInt64LE(at));
    const frame = saved.subarray(at + 8, at + 8 + size);
    if (size < 14 || frame.length < size) break;
    at += 8 + size;
    const n: Neighbour = { device: "", port: "", description: "" };
    // Two addresses and the frame type come first, then the fields.
    for (let i = 14; i + 2 <= frame.length;) {
      const head = frame.readUInt16BE(i), type = head >> 9, body = frame.subarray(i + 2, i + 2 + (head & 511));
      if (!type) break;
      if (type === 2) n.port = body[0] === 3 ? body.subarray(1, 7).toString("hex").replace(/(..)(?=.)/g, "$1:") : clean(body.subarray(1));
      if (type === 4) n.description = clean(body);
      if (type === 5) n.device = clean(body);
      i += 2 + (head & 511);
    }
    found.push(n);
  }
  return found;
}
