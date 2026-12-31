import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import towns from "../../cms/app/components/scene/towns.json";
import { gather, landDots, onGlobe, onLand, skyOf, sunOver, sunSpot } from "../../cms/app/components/scene/earth";

const deg = (rad: number) => (rad * 180) / Math.PI, height = (lat: number, lon: number, iso: string) => deg(Math.asin(sunOver(lat, lon, Date.parse(iso)).y));
describe("the sun where the hotel is", () => {
  // Known heights: at the solstices and equinox the noon height follows from the latitude alone.
  it("is as high as it really is", () => {
    expect(height(51.48, 0, "2026-06-21T12:02:00Z")).toBeCloseTo(90 - 51.48 + 23.44, 0);
    expect(height(51.48, 0, "2026-12-21T11:58:00Z")).toBeCloseTo(90 - 51.48 - 23.44, 0);
    expect(height(-33.87, 151.21, "2026-12-21T01:53:00Z")).toBeCloseTo(90 - 33.87 + 23.44, 0);
    expect(Math.abs(sunSpot(Date.parse("2026-03-20T14:46:00Z")).lat)).toBeLessThan(0.1);
  });
  it("sets when it sets there, not on this computer's clock", () => {
    // Sydney, 31 December 2026: sunset is at 20:09 local time, 09:09 UTC.
    expect(height(-33.87, 151.21, "2026-12-31T08:50:00Z")).toBeGreaterThan(1);
    expect(height(-33.87, 151.21, "2026-12-31T09:30:00Z")).toBeLessThan(-1);
  });
  it("shines on the front of a hotel at noon, on both halves of the world, and rises in the east", () => {
    for (const [lat, lon, noon, morning] of [[51.5, 0, "2026-03-20T12:07:00Z", "2026-03-20T07:00:00Z"], [-33.9, 151.2, "2026-03-20T02:02:00Z", "2026-03-19T21:00:00Z"]] as const) {
      const n = sunOver(lat, lon, Date.parse(noon)), m = sunOver(lat, lon, Date.parse(morning));
      expect(n.z).toBeGreaterThan(0.3); expect(Math.abs(n.x)).toBeLessThan(0.05); expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1);
      expect(Math.sign(m.x)).toBe(lat > 0 ? 1 : -1); // Seen from the front, east is on the right in the north and on the left in the south.
    }
  });
});
describe("the globe", () => {
  it("knows land from sea", () => {
    for (const [lat, lon] of [[48, 10], [-25, 134], [40, -100], [-10, -55], [20, 78], [5, 20], [36, 138], [72, -40]]) expect(onLand(lat, lon), `${lat} ${lon}`).toBe(true);
    for (const [lat, lon] of [[0, -30], [-30, 80], [30, -160], [-55, -120], [40, -40], [-37, 160], [15, 65]]) expect(onLand(lat, lon), `${lat} ${lon}`).toBe(false);
    expect(landDots(6000).length / 6000).toBeGreaterThan(0.24); expect(landDots(6000).length / 6000).toBeLessThan(0.38); // Land covers 29% of the Earth.
  });
  it("puts a place where it belongs", () => {
    expect(onGlobe(0, 0, 5)).toEqual({ x: 0, y: 0, z: 5 }); expect(onGlobe(90, 0, 5).y).toBeCloseTo(5); expect(onGlobe(0, 90, 5).x).toBeCloseTo(5);
  });
  it("lights the same towns the airport list has", () => {
    const list = JSON.parse(readFileSync(new URL("../data/airports.json", import.meta.url), "utf8")) as { lat: number; lon: number }[];
    expect(towns.join()).toBe(list.flatMap((a) => [Math.round(a.lat * 10), Math.round(a.lon * 10)]).join());
  });
  it("puts hotels of one city on one pin, also across the date line, and never loses one", () => {
    const at = (id: string, lat: number, lon: number) => ({ id, lat, lon });
    const pins = gather([at("a", -33.9, 151.2), at("b", -33.8, 151.0), at("c", -37.8, 145), at("d", 10, 179.9), at("e", 10, -179.9)], 1.2);
    expect(pins.map((p) => p.hotels)).toEqual([["a", "b"], ["c"], ["d", "e"]]);
    expect(Math.abs(pins[2].lon)).toBeGreaterThan(179.5);
  });
});
it("draws the weather that was measured, and none without a reading", () => {
  expect(skyOf(undefined)).toEqual({ cloud: null, fall: null, much: 0 });
  expect(skyOf(0)).toMatchObject({ cloud: 0, fall: null }); expect(skyOf(3)).toMatchObject({ cloud: 1, fall: null });
  expect(skyOf(61)).toMatchObject({ fall: "rain" }); expect(skyOf(65).much).toBeGreaterThan(skyOf(61).much); expect(skyOf(75)).toMatchObject({ fall: "snow" }); expect(skyOf(95)).toMatchObject({ fall: "rain", cloud: 1 });
});
