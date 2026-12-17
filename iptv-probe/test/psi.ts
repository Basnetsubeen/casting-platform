// Build the TS packets carrying a PSI section (CRC left zero: the reader must not need it); long sections span packets.
export const psi = (pid: number, tableId: number, body: Buffer): Buffer => {
  const len = 5 + body.length + 4;
  const payload = Buffer.concat([Buffer.from([0, tableId, 0xb0 | (len >> 8), len & 0xff, 0, 1, 0xc1, 0, 0]), body, Buffer.alloc(4)]);
  const pkts: Buffer[] = [];
  for (let o = 0; o < payload.length; o += 184) {
    const pkt = Buffer.alloc(188, 0xff);
    pkt.set([0x47, (o === 0 ? 0x40 : 0) | (pid >> 8), pid & 0xff, 0x10], 0);
    payload.copy(pkt, 4, o, o + 184);
    pkts.push(pkt);
  }
  return Buffer.concat(pkts);
};
export const pat = (pmtPid = 0x100) => psi(0, 0, Buffer.from([0, 0, 0xe0, 0x10, 0, 1, 0xe0 | (pmtPid >> 8), pmtPid & 0xff]));
export const es = (type: number, pid: number, desc: number[] = []) => Buffer.from([type, 0xe0 | (pid >> 8), pid & 0xff, 0xf0, desc.length, ...desc]);
export const pmt = (...streams: Buffer[]) => psi(0x100, 2, Buffer.concat([Buffer.from([0xe1, 0, 0xf0, 0]), ...streams]));

