/** What a client says before encryption starts. `host` is null when it shows no usable website name. */
export interface Hello { host: string | null; alpn: string[] }
/** Largest first message accepted. Real ones stay below 4 KB. */
export const MAX_HELLO = 32 * 1024;
const HOST = /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9-]{2,63}$/;

/** "more": wait for more bytes. "other": this isn't TLS. The bytes come from any device, so every length is checked. */
export function readHello(data: Buffer): Hello | "more" | "other" {
  const parts: Buffer[] = [];
  let have = 0, need = 4;
  for (let at = 0; have < need; ) {
    if (data.length > at && data[at] !== 22 || data.length > at + 1 && data[at + 1] !== 3) return "other";
    if (data.length < at + 5) return "more";
    const size = data.readUInt16BE(at + 3), part = data.subarray(at + 5, at + 5 + size);
    if (!size || size > 16_384 + 256) return "other";
    parts.push(part);
    have += part.length;
    if (have >= 4 && need === 4) {
      const head = Buffer.concat(parts);
      if (head[0] !== 1) return "other";
      need = 4 + head.readUIntBE(1, 3);
      if (need > MAX_HELLO) return "other";
    }
    if (part.length < size && have < need) return "more";
    at += 5 + size;
  }
  try { return extensions(Buffer.concat(parts).subarray(4, need)); } catch { return { host: null, alpn: [] }; }
}

function extensions(b: Buffer): Hello {
  const out: Hello = { host: null, alpn: [] };
  let at = 34;
  at += 1 + b.readUInt8(at);
  at += 2 + b.readUInt16BE(at);
  at += 1 + b.readUInt8(at);
  if (at >= b.length) return out;
  const end = at + 2 + b.readUInt16BE(at);
  for (at += 2; at + 4 <= end; ) {
    const type = b.readUInt16BE(at), value = b.subarray(at + 4, at + 4 + b.readUInt16BE(at + 2));
    if (type === 0 && value.readUInt8(2) === 0) {
      const host = value.toString("latin1", 5, 5 + value.readUInt16BE(3)).toLowerCase();
      if (HOST.test(host)) out.host = host;
    } else if (type === 16)
      for (let i = 2; i < value.length; i += 1 + value[i]) out.alpn.push(value.toString("latin1", i + 1, i + 1 + value[i]));
    at += 4 + value.length;
  }
  return out;
}
