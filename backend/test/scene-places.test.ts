import { describe, expect, it } from "vitest";
import { CELL, dots, hotelPlan, sunAt } from "../../cms/app/components/scene/places";

const rooms = (floor: number, n: number) => ({ rooms: Array.from({ length: n }, (_, i) => String(floor * 100 + i + 1)) });

describe("3D hotel", () => {
  it("gives every room its own window inside the walls", () => {
    for (const n of [1, 5, 6, 20, 61]) {
      const p = hotelPlan([rooms(1, n), rooms(2, Math.ceil(n / 2))]);
      expect(p.spots).toHaveLength(n + Math.ceil(n / 2));
      expect(new Set(p.spots.map((s) => [s.x, s.y, s.z].map((v) => v.toFixed(3)).join())).size).toBe(p.spots.length);
      for (const s of p.spots) {
        expect(Math.abs(s.x)).toBeLessThanOrEqual(p.width / 2);
        expect(Math.abs(s.z)).toBeLessThanOrEqual(p.depth / 2);
        expect(s.y + CELL.h / 2).toBeLessThan(p.height);
      }
    }
  });
  it("draws an empty hotel without failing", () => expect(hotelPlan([]).spots).toEqual([]));
});

describe("3D light and traffic", () => {
  it("has the sun up by day and down by night", () => {
    expect(sunAt(12).y).toBeGreaterThan(0.5);
    expect(sunAt(0).y).toBeLessThan(0);
    for (const h of [0, 6, 12.5, 18, 23.9]) { const s = sunAt(h); expect(Math.hypot(s.x, s.y, s.z)).toBeCloseTo(1); }
  });
  it("shows no traffic when nothing was measured or nothing moves", () => {
    for (const v of [null, undefined, 0, -1, NaN]) expect(dots(v)).toBe(0);
    expect(dots(0.1)).toBe(1);
    expect(dots(1000)).toBeGreaterThan(dots(10));
    expect(dots(1e9)).toBe(14);
  });
});
