const MAC = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/;

/** dnsmasq lease lines: `<expiry> <mac> <ip> <hostname> <client-id>`. */
export function parseLeases(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split("\n")) {
    const [, mac, ip] = line.trim().split(/\s+/);
    if (mac && ip && MAC.test(mac.toLowerCase())) out.set(ip, mac.toLowerCase());
  }
  return out;
}

function parseJsonArray(text: string): unknown[] {
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

/** `ip -j neigh show`: entries with a MAC that aren't FAILED / INCOMPLETE. */
export function parseNeigh(json: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of parseJsonArray(json)) {
    const e = raw as { dst?: string; lladdr?: string; state?: string[] };
    const bad = (e.state ?? []).some((s) => s === "FAILED" || s === "INCOMPLETE");
    if (e.dst && e.lladdr && !bad) out.set(e.dst, e.lladdr.toLowerCase());
  }
  return out;
}

/** `tc -s -j class show`: class minor (tc prints it in hex) → bytes sent through the class. */
export function parseTcClassStats(json: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const raw of parseJsonArray(json)) {
    const e = raw as { handle?: string; stats?: { bytes?: number } };
    const minor = e.handle?.split(":")[1];
    if (minor && typeof e.stats?.bytes === "number") out.set(parseInt(minor, 16), e.stats.bytes);
  }
  return out;
}
