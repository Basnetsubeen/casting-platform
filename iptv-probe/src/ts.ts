// True when the datagram carries MPEG-TS: sync byte 0x47 at the payload start and every 188 bytes.
export function hasTsPacket(buf: Buffer, rtp: boolean): boolean {
  let off = 0;
  if (rtp) {
    if (buf.length < 12 || buf[0] >> 6 !== 2) return false;
    off = 12 + 4 * (buf[0] & 0x0f);
    if (buf[0] & 0x10) {
      if (buf.length < off + 4) return false;
      off += 4 + 4 * buf.readUInt16BE(off + 2);
    }
  }
  if (buf.length - off < 188) return false;
  for (let i = off; i < buf.length; i += 188) if (buf[i] !== 0x47) return false;
  return true;
}
