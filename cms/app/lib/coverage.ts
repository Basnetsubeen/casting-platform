/** Estimates how strong the Wi-Fi is on a floor, from distances, the kind of walls, and the walls someone drew. */
export type Band = "2.4" | "5" | "6";
/** An access point on a drawing, in metres from its top left corner. `covers` are the channels it takes up. */
export type Placed = { id: string; name: string; x: number; y: number; power: number | null; covers: number[]; /** On the floor right above or below. */ other?: true };

/** How much is lost for each tenfold distance. 22 and 30 are ITU-R P.1238's for commercial space and offices. 38, for thick walls, is our own choice. */
export const WALLS = {
  open: { name: "Open, such as a lobby or hall", loss: 22 },
  light: { name: "Rooms with light walls", loss: 30 },
  solid: { name: "Rooms with brick or concrete walls", loss: 38 },
} as const;
/** What one wall takes, in dB. Within the ranges at interline.pl (Building Materials and Wi-Fi Signal Loss), for 12 cm of brick and 20 cm of concrete. 6 GHz is taken as 5 GHz. */
export const BARRIERS = {
  light: { name: "Light partition", loss: { "2.4": 4, "5": 7, "6": 7 } },
  brick: { name: "Brick", loss: { "2.4": 9, "5": 17, "6": 17 } },
  concrete: { name: "Concrete", loss: { "2.4": 24, "5": 35, "6": 35 } },
  metal: { name: "Metal, such as a lift or cold room", loss: { "2.4": 25, "5": 30, "6": 30 } },
} as const satisfies Record<string, { name: string; loss: Record<Band, number> }>;
/** A wall on the drawing, in metres from its top left corner. */
export type Barrier = { x1: number; y1: number; x2: number; y2: number; kind: keyof typeof BARRIERS };
const MHZ: Record<Band, number> = { "2.4": 2440, "5": 5500, "6": 6500 };
/** What an access point is taken to send with when its controller doesn't say, in dBm. */
export const ASSUMED: Record<Band, number> = { "2.4": 14, "5": 18, "6": 18 };
/** Cisco plans calls for -67 dBm or better. */
export const LEVELS = [{ id: "good", from: -67, name: "Good for calls and casting" }, { id: "fair", from: -75, name: "Works, but slower" }, { id: "weak", from: -82, name: "Weak, and drops out" }, { id: "none", from: -Infinity, name: "No Wi-Fi to count on" }] as const;
export const levelOf = (dbm: number | null) => LEVELS.find((l) => (dbm ?? -Infinity) >= l.from)!;

/** What the ceiling takes, in dB: ITU-R P.1238's for one floor of an office, 14 on 2.4 GHz, 16 on 5.2 and 22 on 5.8. 5 GHz is between the two, and 6 GHz is taken as 5.8. */
export const CEILING: Record<Band, number> = { "2.4": 14, "5": 19, "6": 22 };
/** From one floor to the next, in metres. */
const STOREY = 3;
/** ITU-R P.1238 on one floor, for a phone whose aerial neither adds nor loses. */
export const signal = (power: number, band: Band, loss: number, metres: number) => power - (20 * Math.log10(MHZ[band]) + loss * Math.log10(Math.max(1, metres)) - 28);
const between = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** How far apart, and how strong there, also from the floor above or below. */
const apart = (metres: number, other?: boolean) => (other ? Math.hypot(metres, STOREY) : metres);
const heard = (power: number | null, band: Band, loss: number, metres: number, other?: boolean) => signal(power ?? ASSUMED[band], band, loss, apart(metres, other)) - (other ? CEILING[band] : 0);
/** Which side of the line from `a` to `b` a place is on. On the line counts as one side, so nothing is on both sides of a wall. */
const side = (ax: number, ay: number, bx: number, by: number, x: number, y: number) => ((bx - ax) * (y - ay) - (by - ay) * (x - ax) >= 0 ? 1 : -1);
/** What the drawn walls between two places take. */
const through = (walls: Barrier[], band: Band, a: { x: number; y: number }, b: { x: number; y: number }) => walls.reduce((sum, w) =>
  side(w.x1, w.y1, w.x2, w.y2, a.x, a.y) * side(w.x1, w.y1, w.x2, w.y2, b.x, b.y) < 0 && side(a.x, a.y, b.x, b.y, w.x1, w.y1) * side(a.x, a.y, b.x, b.y, w.x2, w.y2) < 0 ? sum + BARRIERS[w.kind].loss[band] : sum, 0);

export function strongest(points: Placed[], band: Band, loss: number, x: number, y: number, walls: Barrier[] = []) {
  let best: { point: Placed; dbm: number } | null = null;
  for (const point of points) {
    const free = heard(point.power, band, loss, between(point, { x, y }), point.other);
    // Walls only take away, so most access points are out before their walls are counted.
    if (best && free <= best.dbm) continue;
    const dbm = free - through(walls, band, point, { x, y });
    if (!best || dbm > best.dbm) best = { point, dbm };
  }
  return best;
}
/** Pairs that share a channel and hear each other well enough to have to take turns, the loudest first. */
export function clashes(points: Placed[], band: Band, loss: number, walls: Barrier[] = []) {
  return points.flatMap((a, i) => points.slice(i + 1).flatMap((b) => {
    const other = a.other || b.other, flat = between(a, b), metres = apart(flat, other), dbm = heard(Math.max(a.power ?? ASSUMED[band], b.power ?? ASSUMED[band]), band, loss, flat, other) - through(walls, band, a, b);
    return !(a.other && b.other) && dbm >= -75 && a.covers.some((c) => b.covers.includes(c)) ? [{ a, b, metres, dbm }] : [];
  })).sort((p, q) => q.dbm - p.dbm);
}

/** How far a planned access point gets to this strength, in metres, with no drawn wall in the way. */
const reachOf = (band: Band, loss: number, dbm: number) => 10 ** ((signal(ASSUMED[band], band, loss, 1) - dbm) / loss);
/** The most access points suggested in one go. More than this usually means the scale is wrong. */
export const MOST_SUGGESTED = 100;
/** Evenly spread places that bring every corner of an area up to calls, next to what is there already. Null when that takes too many. */
export function suggest(area: { x: number; y: number; w: number; h: number }, points: Placed[], band: Band, loss: number, walls: Barrier[] = []): { x: number; y: number }[] | null {
  if (!(area.w > 0 && area.h > 0)) return [];
  if (walls.length) return around(walls, area, points, band, loss);
  const calls = LEVELS[0].from, reach = reachOf(band, loss, calls);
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

/** The same with walls drawn: each next one goes where it serves the most that isn't served yet. */
function around(walls: Barrier[], area: { x: number; y: number; w: number; h: number }, points: Placed[], band: Band, loss: number): { x: number; y: number }[] | null {
  // One decibel to spare, because only the middle of each small square is looked at.
  const calls = LEVELS[0].from, reach = reachOf(band, loss, calls + 1), cols = Math.ceil(area.w / reach * 4), rows = Math.ceil(area.h / reach * 4);
  // One access point serves about 50 squares, so this many always take more than MOST_SUGGESTED.
  if (cols * rows > 6000) return null;
  const spots = Array.from({ length: cols * rows }, (_, i) => ({ x: area.x + (i % cols + 0.5) * area.w / cols, y: area.y + (Math.floor(i / cols) + 0.5) * area.h / rows }));
  const left = new Set(spots.filter((s) => (strongest(points, band, loss, s.x, s.y, walls)?.dbm ?? -Infinity) < calls)), chosen: { x: number; y: number }[] = [];
  const serves = spots.map((a) => spots.filter((b) => { const m = between(a, b); return m <= reach && signal(ASSUMED[band], band, loss, m) - through(walls, band, a, b) >= calls + 1; }));
  while (left.size) {
    if (chosen.length === MOST_SUGGESTED) return null;
    let best = { at: spots[0], count: 0, far: 0 };
    spots.forEach((at, i) => {
      const fresh = serves[i].filter((s) => left.has(s)), far = fresh.reduce((sum, s) => sum + between(at, s), 0);
      // Between equals, the one in the middle of what it serves.
      if (fresh.length > best.count || (fresh.length === best.count && far < best.far)) best = { at, count: fresh.length, far };
    });
    chosen.push(best.at);
    for (const s of serves[spots.indexOf(best.at)]) left.delete(s);
  }
  return chosen;
}
