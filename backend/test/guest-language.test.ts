import { expect, it } from "vitest";
import { languageOf } from "../src/guest-services/language.js";
import { aimedAt } from "../src/campaigns.js";
import { classJson } from "../src/tv/schema.js";

it("reads the codes property systems send", () => {
  // FIAS keeps EA, GE and SP of its own; Opera and others send ISO codes, with or without a country.
  expect(["EA", "GE", "SP", "FR", "ja", "de-AT", "pt_BR", "PO", "RL", "RS", "RI", "ZH", " en "].map(languageOf)).toEqual(["en", "de", "es", "fr", "ja", "de", "pt", "pt", "ru", "ru", "id", "zh", "en"]);
  expect([null, undefined, "", "E", "English", "12"].map(languageOf)).toEqual([null, null, null, null, null, null]);
});

it("shows an offer for German guests to a guest FIAS calls GE", () => {
  const now = new Date(), room = { roomNumber: "101", stayId: "s", isActive: true, guestDisplayName: "A", reservationId: "1", guestDeparture: null, guestVip: null, guestLanguage: "GE" };
  const offer = { audience: "language", audienceValues: ["de"] } as never;
  expect(aimedAt(offer, { roomNumber: "101", guest: room, groups: [] } as never, now)).toBe(true);
  expect(aimedAt(offer, { roomNumber: "101", guest: { ...room, guestLanguage: "SP" }, groups: [] } as never, now)).toBe(false);
});

it("keeps the TV's own language with a room class", () => {
  const cls = { themeId: "t", showWelcome: true, showClock: true, showWeather: true, showAnnouncements: true, tiles: [] };
  expect(classJson.parse({ ...cls, language: "fr" }).language).toBe("fr");
  expect(classJson.parse(cls).language).toBeUndefined();
  expect(classJson.safeParse({ ...cls, language: "xx" }).success).toBe(false);
});
