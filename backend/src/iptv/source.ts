/** Normalises a multicast source to `udp://g:p` or `rtp://g:p`; null when it isn't one. Accepts the M3U `udp://@g:p` form. */
export function parseSource(value: string): string | null {
  const m = /^(udp|rtp):\/\/@?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/.exec(value.trim());
  if (!m) return null;
  const octets = m.slice(2, 6).map(Number);
  const port = Number(m[6]);
  if (octets.some((o) => o > 255) || octets[0] < 224 || octets[0] > 239 || port < 1 || port > 65535) return null;
  return `${m[1]}://${octets.join(".")}:${port}`;
}
