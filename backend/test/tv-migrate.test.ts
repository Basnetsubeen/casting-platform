import { describe, it, expect } from "vitest";
import { navToTiles, seedDefaults } from "../src/tv/migrate.js";

const DEFAULT_NAV = [
  { label: "Radio", icon: "radio" }, { label: "TV", icon: "tv" }, { label: "Cast", icon: "cast", highlight: true },
  { label: "Menus", icon: "menus", view: "menus" }, { label: "Connect", icon: "link" }, { label: "Concierge", icon: "concierge" }];
const FOUR = [["cast", "Cast", "all"], ["menus", "Menus", "all"], ["wifi", "Connect", "all"], ["services", "Concierge", "all"]];

describe("navToTiles", () => {
  it("maps the built-in default nav: Wire 2, hide 2", () => {
    const { tiles, dropped } = navToTiles(DEFAULT_NAV);
    expect(tiles.map((t) => [t.type, t.label, t.items])).toEqual(FOUR);
    expect(tiles[0].highlight).toBe(true);
    expect(tiles[2].wifi).toEqual({ networkName: "HotelGuest" });
    expect(dropped).toEqual(["Radio", "TV"]);
  });
  it("uses the built-in default when nav is empty or not an array", () => {
    for (const nav of [null, [], "x"]) expect(navToTiles(nav).tiles.map((t) => [t.type, t.label, t.items])).toEqual(FOUR);
  });
  it("drops entries it cannot map and keeps their labels", () => {
    const r = navToTiles([{ label: "Spa", icon: "spa" }, { label: "Events", icon: "calendar" }]);
    expect(r.dropped).toEqual(["Spa"]);
    expect(r.tiles.map((t) => [t.id, t.type])).toEqual([["t1", "events"]]);
  });
});

describe("seedDefaults", () => {
  it("builds the Classic theme from the landing colours", () => {
    const s = seedDefaults({ primaryColor: "#8A6A2F", secondaryColor: "#23262B", tertiaryColor: "#CCCC00", quaternaryColor: "#00CC00",
      logoUrl: "/l.png", backgroundImageUrl: "/a.jpg", tvBackgroundImageUrl: "/b.jpg", showDateTime: true, showTemperature: false, tvNavItems: null });
    expect(s.theme.json).toEqual({ colors: { primary: "#8A6A2F", secondary: "#23262B", tertiary: "#CCCC00", quaternary: "#00CC00", text: "#FFFFFF" },
      logoUrl: "/l.png", backgroundImageUrl: "/b.jpg", font: "modern", tileStyle: "rounded" });
    expect(s.cls.json).toMatchObject({ showWelcome: true, showClock: true, showWeather: false, showAnnouncements: false });
  });
  it("falls back for bad colours and background", () => {
    const s = seedDefaults({ primaryColor: "red", secondaryColor: "#23262B", tertiaryColor: "", quaternaryColor: "#00CC00",
      backgroundImageUrl: "/a.jpg", showDateTime: false, showTemperature: false, tvNavItems: null });
    expect(s.theme.json.colors.primary).toBe("#8A6A2F");
    expect(s.theme.json.backgroundImageUrl).toBe("/a.jpg");
  });
});
