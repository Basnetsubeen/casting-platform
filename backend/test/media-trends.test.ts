import { expect, it } from "vitest";
import { castAudience, mediaTrends } from "../../cms/app/lib/media-trends";
it("flags falling time per launch while excluding today and sparse app samples", () => {
  const data = Array.from({ length: 15 }, (_, i) => ({
    apps: {
      Cinema: [4, i < 7 ? 1800 : i === 14 ? 500000 : 600] as [number, number],
      Rare: [1, 450] as [number, number],
    },
  }));
  expect(mediaTrends(castAudience(data))).toMatchObject([
    { name: "Cinema", loss: true, mean: 150, before: 450, current: { starts: 28, days: 7 } },
  ]);
  expect(castAudience(data.slice(1))).toEqual([]);
});
