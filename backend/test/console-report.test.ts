import { expect, it } from "vitest";
import { figures, perDay, tally } from "../../cms/app/lib/report.js";

it("counts what comes up, and every day in between", () => {
  expect(tally(["TV", "Chromecast", "TV"])).toEqual([{ name: "TV", value: 2 }, { name: "Chromecast", value: 1 }]);
  const at = (d: number, h: number) => new Date(2026, 9, d, h).getTime();
  // The newest is first in the lists this reads, and clocks change in October or November in many places.
  expect(perDay([at(26, 1), at(24, 23), at(24, 0)])).toEqual([{ name: "2026-10-24", value: 2 }, { name: "2026-10-25", value: 0 }, { name: "2026-10-26", value: 1 }]);
  expect(perDay([at(3, 5)])).toEqual([{ name: "2026-10-03", value: 1 }]);
  expect(perDay([])).toEqual([]);
});
it("leaves missing readings out of the figures, and never calls them zero", () => {
  expect(figures([null, 4, 8, null])).toEqual({ average: 6, highest: 8, lowest: 4 });
  expect(figures([null, null])).toBeNull();
});
