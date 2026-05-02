import type { LandingPageData } from "../types/landing";

/** Guest pairing URL encoded into QR codes on the casting instructions screen */
export function buildPairingUrl(
  data: LandingPageData,
  roomNumber: string,
  pairingCode: string,
): string {
  const host = data.pairingSiteHost?.trim();
  if (host) {
    const cleaned = host.replace(/^https?:\/\//, "");
    const isLocal =
      cleaned.startsWith("localhost") || cleaned.startsWith("127.0.0.1");
    const proto = isLocal ? "http" : "https";
    return `${proto}://${cleaned}/?pair=1&room=${encodeURIComponent(roomNumber)}&code=${encodeURIComponent(pairingCode)}`;
  }
  return `${window.location.origin}/?pair=1&room=${encodeURIComponent(roomNumber)}&code=${encodeURIComponent(pairingCode)}`;
}
