import { expect, it } from "vitest";
import type { LandingPageData } from "../types/landing";
import { buildPairingUrl } from "../utils/pairUrl";

const link = (pairingSiteHost: string | null) => buildPairingUrl({ pairingSiteHost } as LandingPageData, "101", "1234");

it.each([
  ["172.17.50.21:5173", "http://172.17.50.21:5173"],
  ["localhost:5173", "http://localhost:5173"],
  ["guest.example.com", "https://guest.example.com"],
  ["http://tv.hotel.lan/", "http://tv.hotel.lan"],
  ["https://10.0.0.5", "https://10.0.0.5"],
  [" ", window.location.origin],
])("a phone can open the link for %s", (host, origin) => {
  expect(link(host)).toBe(`${origin}/?pair=1&room=101&code=1234`);
});
