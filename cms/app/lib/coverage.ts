/** Estimates how strong the Wi-Fi is on a floor. It knows distances and the kind of walls, not where each wall is. */
export type Band = "2.4" | "5" | "6";
/** An access point on a drawing, in metres from its top left corner. `covers` are the channels it takes up. */
export type Placed = { id: string; name: string; x: number; y: number; power: number | null; covers: number[] };

/** How much is lost for each tenfold distance. 22 and 30 are ITU-R P.1238's for commercial space and offices. 38, for thick walls, is our own choice. */
export const WALLS = {
  open: { name: "Open, such as a lobby or hall", loss: 22 },
  light: { name: "Rooms with light walls", loss: 30 },
  solid: { name: "Rooms with brick or concrete walls", loss: 38 },
} as const;
const MHZ: Record<Band, number> = { "2.4": 2440, "5": 5500, "6": 6500 };
/** What an access point is taken to send with when its controller doesn't say, in dBm. */
export const ASSUMED: Record<Band, number> = { "2.4": 14, "5": 18, "6": 18 };
/** Cisco plans calls for -67 dBm or better. */
export const LEVELS = [{ id: "good", from: -67, name: "Good for calls and casting" }, { id: "fair", from: -75, name: "Works, but slower" }, { id: "weak", from: -82, name: "Weak, and drops out" }, { id: "none", from: -Infinity, name: "No Wi-Fi to count on" }] as const;
export const levelOf = (dbm: number | null) => LEVELS.find((l) => (dbm ?? -Infinity) >= l.from)!;

/** ITU-R P.1238 on one floor, for a phone whose aerial neither adds nor loses. */
export const signal = (power: number, band: Band, loss: number, metres: number) => power - (20 * Math.log10(MHZ[band]) + loss * Math.log10(Math.max(1, metres)) - 28);
const between = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

export function strongest(points: Placed[], band: Band, loss: number, x: number, y: number) {
  let best: { point: Placed; dbm: number } | null = null;
  for (const point of points) { const dbm = signal(point.power ?? ASSUMED[band], band, loss, between(point, { x, y })); if (!best || dbm > best.dbm) best = { point, dbm }; }
  return best;
}
/** Pairs that share a channel and hear each other well enough to have to take turns, the loudest first. */
export function clashes(points: Placed[], band: Band, loss: number) {
  return points.flatMap((a, i) => points.slice(i + 1).flatMap((b) => {
    const metres = between(a, b), dbm = signal(Math.max(a.power ?? ASSUMED[band], b.power ?? ASSUMED[band]), band, loss, metres);
    return dbm >= -75 && a.covers.some((c) => b.covers.includes(c)) ? [{ a, b, metres, dbm }] : [];
  })).sort((p, q) => q.dbm - p.dbm);
}

/** The most access points suggested in one go. More than this usually means the scale is wrong. */
export const MOST_SUGGESTED = 100;
/** Evenly spread places that bring every corner of an area up to calls, next to what is there already. Null when that takes too many. */
export function suggest(area: { x: number; y: number; w: number; h: number }, points: Placed[], band: Band, loss: number): { x: number; y: number }[] | null {
  if (!(area.w > 0 && area.h > 0)) return [];
  const calls = LEVELS[0].from, reach = 10 ** ((signal(ASSUMED[band], band, loss, 1) - calls) / loss);
  // Each one serves a cell, and is no further from that cell's corners than it reaches.
  let best: { cols: number; rows: number } | null = null;
  for (let cols = Math.max(1, Math.ceil(area.w / 2 / reach)); cols <= MOST_SUGGESTED; cols++) {
    const half = area.w / cols / 2;
    if (half >= reach) continue;
    const rows = Math.ceil(area.h / 2 / Math.sqrt(reach ** 2 - half ** 2));
    if (!best || cols * rows < best.cols * best.rows) best = { cols, rows };
  }
  if (!best) return null;
  const w = area.w / best.cols, h = area.h / best.rows, fifths = [0, 0.25, 0.5, 0.75, 1];
  const spots = Array.from({ length: best.cols * best.rows }, (_, i) => ({ x: area.x + i % best.cols * w, y: area.y + Math.floor(i / best.cols) * h }))
    .filter((c) => fifths.some((fy) => fifths.some((fx) => (strongest(points, band, loss, c.x + fx * w, c.y + fy * h)?.dbm ?? -Infinity) < calls)))
    .map((c) => ({ x: c.x + w / 2, y: c.y + h / 2 }));
  return spots.length <= MOST_SUGGESTED ? spots : null;
}
