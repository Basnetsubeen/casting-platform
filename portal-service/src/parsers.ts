import { isIPv4 } from "node:net";

const MAC = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/;

/** dnsmasq lease lines: `<expiry> <mac> <ip> <hostname> <client-id>`. */
export function parseLeases(text: string, now = Date.now()): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split("\n")) {
    const [until, mac, ip] = line.trim().split(/\s+/);
    if (until !== "0" && !(Number(until) * 1000 > now)) continue;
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

/** `ip -j neigh show`: IPv4 entries with a MAC that aren't FAILED / INCOMPLETE. */
export function parseNeigh(json: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of parseJsonArray(json)) {
    const e = raw as { dst?: string; lladdr?: string; state?: string[] };
    const bad = (e.state ?? []).some((s) => s === "FAILED" || s === "INCOMPLETE");
    if (e.dst && isIPv4(e.dst) && e.lladdr && !bad) out.set(e.dst, e.lladdr.toLowerCase());
  }
  return out;
}

/** `tc -s -j class show`: class minor (tc prints it in hex) → bytes sent through the class. */
export function parseTcClassStats(json: string): Map<number, number> {
  const out = new Map<number, number>();
  // Some iproute2 builds still print HTB class statistics as text under -j.
  for (const match of json.matchAll(/^class htb 1:([0-9a-f]+) [^\n]*\n\s*Sent (\d+) bytes/gim)) {
    out.set(parseInt(match[1], 16), Number(match[2]));
  }
  for (const raw of parseJsonArray(json)) {
    const e = raw as { handle?: string; bytes?: number; stats?: { bytes?: number } };
    const minor = e.handle?.split(":")[1];
    const bytes = e.bytes ?? e.stats?.bytes;
    if (minor && typeof bytes === "number") out.set(parseInt(minor, 16), bytes);
  }
  return out;
}
