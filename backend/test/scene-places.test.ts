import { describe, expect, it } from "vitest";
import { CELL, cityPlan, dots, flowPlan, hotelPlan, sunAt } from "../../cms/app/components/scene/places";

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

/** The smallest distance between any two places. */
const nearest = (at: { x: number; z: number }[]) => Math.min(...at.flatMap((a, i) => at.slice(i + 1).map((b) => Math.hypot(a.x - b.x, a.z - b.z))));

describe("3D flow and city", () => {
  it("keeps every line and network apart, and on its own side", () => {
    for (const [l, r] of [[1, 1], [2, 7], [0, 24], [12, 0], [3, 95]]) {
      const p = flowPlan(l, r), all = [...p.left, ...p.right];
      expect(all).toHaveLength(l + r);
      expect(p.left.every((n) => n.x < -2) && p.right.every((n) => n.x > 2)).toBe(true);
      expect(all.every((n) => Math.abs(n.x) <= p.wide + 0.01 && Math.abs(n.z) <= p.reach)).toBe(true);
      if (all.length > 1) expect(nearest(all)).toBeGreaterThan(1.2);
    }
  });
  it("gives every hotel its own plot, whatever the size of its region", () => {
    for (const sizes of [[1], [3, 1, 2], [40, 1, 9, 200], [0, 2]]) {
      const p = cityPlan(sizes.map((n, r) => ({ hotels: Array.from({ length: n }, (_, i) => `${r}-${i}`) })));
      expect(p.plots).toHaveLength(sizes.reduce((a, b) => a + b));
      expect(p.areas).toHaveLength(sizes.length);
      if (p.plots.length > 1) expect(nearest(p.plots)).toBeGreaterThan(1.5);
      for (const h of p.plots) expect(Math.abs(h.x) <= p.width / 2 && Math.abs(h.z) <= p.depth / 2).toBe(true);
    }
    expect(cityPlan([]).plots).toEqual([]);
  });
});
