import { describe, expect, it } from "vitest";
import { reach, sparks, spring, type P } from "../../cms/app/components/scene/motion.js";

const gap = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const arm: P[] = [[0, 0, 0], [0, 2, 0], [0, 2.7, 1.9], [0, 2.2, 3.3]], long = arm.slice(1).map((p, i) => gap(p, arm[i]));

describe("the bench lamp's arm (inverse kinematics)", () => {
  it.each([[[-3, 1.5, 2]], [[3, 2, 1]], [[0, 4, 0.5]], [[0.4, 1, 1]]] as [P][])("brings its end to %j without stretching or moving its foot", (to) => {
    const at = reach(arm, to);
    expect(gap(at[3], to)).toBeLessThan(0.01);
    expect(at[0]).toEqual(arm[0]);
    at.slice(1).forEach((p, i) => expect(gap(p, at[i])).toBeCloseTo(long[i], 5));
  });
  it("points straight at what is too far away", () => {
    const at = reach(arm, [0, 0, 50]);
    expect(at[3][2]).toBeCloseTo(long[0] + long[1] + long[2], 3);
  });
  it("gives real places for a target on its own foot", () => {
    expect(reach(arm, [0, 0, 0]).flat().every(Number.isFinite)).toBe(true);
  });
  it("moves a little when the target moves a little", () => {
    let was = reach(arm, [-3, 1.5, 2]);
    for (let x = -3; x <= 3; x += 0.05) { const now = reach(arm, [x, 1.5, 2]); now.forEach((p, i) => expect(gap(p, was[i])).toBeLessThan(0.4)); was = now; }
  });
});

describe("spring", () => {
  it("arrives without swinging past, also with few pictures a second", () => {
    for (const step of [1 / 120, 1 / 30, 0.1]) {
      const at = [0], go = [0]; let most = 0;
      for (let t = 0; t < 3; t += step) { spring(at, go, [1], step); most = Math.max(most, at[0]); }
      expect(at[0]).toBeCloseTo(1, 2); expect(most).toBeLessThan(1.01);
    }
  });
});

describe("sparks (particle simulation)", () => {
  const dome = { wide: 2.3, tall: 1.656 }, out = (x: number, y: number, z: number) => Math.hypot(x / dome.wide, y / dome.tall, z / dome.wide);
  it("fall, bounce off the bench and the dome, and go out", () => {
    const s = sparks(40); s.burst([2.35, 0.3, 0], 20);
    expect(s.left.filter((v) => v > 0)).toHaveLength(20);
    let high = 0;
    for (let i = 0; i < 20; i++) { s.step(1 / 30, 0, dome);
      for (let k = 0; k < 20; k++) { const [x, y, z] = s.at.subarray(k * 3, k * 3 + 3); high = Math.max(high, y); expect(y).toBeGreaterThanOrEqual(0); expect(out(x, y, z)).toBeGreaterThan(0.999); } }
    expect(high).toBeGreaterThan(0.35);
    for (let i = 0; i < 60; i++) s.step(1 / 30, 0, dome);
    expect(s.left.every((v) => v <= 0)).toBe(true);
  });
  it("uses the oldest places again when there are too many", () => {
    const s = sparks(10); for (let i = 0; i < 5; i++) s.burst([3, 1, 0], 7);
    expect(s.left.filter((v) => v > 0)).toHaveLength(10);
  });
  it("lands in the same place with 15 or 60 pictures a second", () => {
    const [a, b] = [15, 60].map((n) => { const s = sparks(1); s.burst([3, 1, 0], 1); for (let i = 0; i < n * 0.4; i++) s.step(1 / n, 0, dome); return [...s.at] as P; });
    expect(gap(a, b)).toBeLessThan(0.02);
  });
});
