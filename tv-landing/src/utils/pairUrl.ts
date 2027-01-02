import type { LandingPageData } from "../types/landing";

/** Guest pairing URL encoded into QR codes on the casting instructions screen */
export function buildPairingUrl(
  data: LandingPageData,
  roomNumber: string,
  pairingCode: string,
): string {
  return siteUrl(data, `?pair=1&room=${encodeURIComponent(roomNumber)}&code=${encodeURIComponent(pairingCode)}`);
}

/** A page on the address guests' phones can open. */
export function siteUrl(data: LandingPageData, query: string): string {
  const host = data.pairingSiteHost?.trim().replace(/\/+$/, "");
  return `${host ? pairingOrigin(host) : window.location.origin}/${query}`;
}

/** Keeps a typed http(s)://. A bare IP address or localhost has no certificate, so only site names get https. Same rule in cms/app/tablet/Stay.tsx. */
function pairingOrigin(host: string): string {
  if (/^https?:\/\//i.test(host)) return host;
  return `${/^(localhost|[\d.]+)(:\d+)?$/i.test(host) ? "http" : "https"}://${host}`;
}
