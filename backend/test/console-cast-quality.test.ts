import { expect, it } from "vitest";
import { grade, REASON, worstFirst, type RoomQuality } from "../../cms/app/lib/cast-quality.js";

it("puts the worst room first, and never calls an unknown room good", () => {
  const room = (r: string, score: number | null) => ({ room: r, name: r, score }) as RoomQuality;
  expect([room("10", 90), room("9", null), room("2", 90), room("7", 40)].sort(worstFirst).map((d) => d.room)).toEqual(["7", "2", "10", "9"]);
  expect([null, 100, 85, 84, 60, 59].map((s) => grade(s)[1])).toEqual(["Not known yet", "Good", "Good", "Fair", "Fair", "Poor"]);
  for (const [what, fix] of Object.values(REASON)) expect(what && fix).toBeTruthy();
});
