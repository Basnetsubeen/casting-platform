/** Sizes and positions for the 3D scenes. No drawing here, so it can be tested without a screen. */

export type Spot = { room: string; x: number; y: number; z: number; /** Turned to the side wall. */ side: boolean };
export type Plan = { spots: Spot[]; width: number; depth: number; height: number; front: number; aside: number; floors: number };
export const CELL = { w: 1.25, h: 1.15 };

/** Floors from the bottom up. A long floor goes around the corner, so every room can be seen from one place. */
export function hotelPlan(floors: { rooms: string[] }[]): Plan {
  const most = Math.max(1, ...floors.map((f) => f.rooms.length));
  const front = most <= 5 ? most : Math.ceil(most * 0.62), aside = most - front;
  const width = Math.max(4, front * CELL.w + 0.7), depth = Math.max(3.6, aside * CELL.w + 0.7), base = 1.5;
  const spots = floors.flatMap((f, n) => f.rooms.map((room, i): Spot => {
    const y = base + n * CELL.h + CELL.h / 2, side = i >= front;
    return side ? { room, y, side, x: width / 2, z: depth / 2 - 0.35 - (i - front + 0.5) * CELL.w } : { room, y, side, x: -((front - 1) / 2) * CELL.w + i * CELL.w, z: depth / 2 };
  }));
  return { spots, width, depth, front, aside, floors: floors.length, height: base + floors.length * CELL.h + 0.3 };
}

export type Sun = { x: number; y: number; z: number };
/** Where the sun is at an hour of the day (0 to 24), as a direction. In front of the hotel at noon, behind it when it is low. Below the horizon at night. */
export function sunAt(hour: number): Sun {
  const turn = ((hour - 6) / 12) * Math.PI, up = Math.sin(turn) * 0.95, across = Math.cos(turn);
  const z = up < 0 ? -0.9 - up * 0.9 : -0.9 + up * 1.65, size = Math.hypot(across, up, z);
  return { x: across / size, y: up / size, z: z / size };
}

/** Dots on a cable for a measured speed. None when nothing was measured or nothing moves. */
export const dots = (mbps: number | null | undefined) => (!mbps || mbps < 0 ? 0 : Math.min(14, Math.max(1, Math.round(2 + Math.log10(mbps) * 3.5))));

/** Places on half circles around the device: what comes in on the left, what goes out on the right. A long side gets more rows behind the first. */
export function flowPlan(left: number, right: number) {
  const ROW = 10, GAP = 1.9, rows = Math.max(1, Math.ceil(left / ROW), Math.ceil(right / ROW)), reach = Math.max(6.2, (Math.min(ROW, Math.max(left, right)) * 1.75) / 2.3);
  const side = (n: number, way: 1 | -1) => Array.from({ length: n }, (_, i) => { const row = Math.floor(i / ROW), own = Math.min(ROW, n - row * ROW), a = own === 1 ? 0 : -1.15 + ((i % ROW) / (own - 1)) * 2.3; return { x: way * (Math.cos(a) * reach * 0.62 + reach * 0.5 + row * GAP), z: Math.sin(a) * reach }; });
  return { left: side(left, -1), right: side(right, 1), reach, wide: reach * 1.12 + (rows - 1) * GAP };
}

/** A block of streets for each region, with a plot for each hotel. */
export function cityPlan(regions: { hotels: string[] }[]) {
  const LOT = 1.7, STREET = 1.9, blocks = regions.map((r) => { const wide = Math.max(1, Math.ceil(Math.sqrt(r.hotels.length * 1.5))); return { ...r, wide, deep: Math.max(1, Math.ceil(r.hotels.length / wide)) }; });
  const total = blocks.reduce((n, b) => n + (b.wide * LOT + STREET) * (b.deep * LOT + STREET), 0), most = Math.max(Math.sqrt(total) * 1.35, ...blocks.map((b) => b.wide * LOT + STREET));
  let x = 0, z = 0, row = 0, width = 0; const areas: { x: number; z: number; w: number; d: number }[] = [], plots: { hotel: string; x: number; z: number }[] = [];
  for (const b of blocks) {
    const w = b.wide * LOT, d = b.deep * LOT; if (x && x + w > most) { x = 0; z += row + STREET; row = 0; }
    areas.push({ x: x + w / 2, z: z + d / 2, w, d }); b.hotels.forEach((hotel, i) => plots.push({ hotel, x: x + ((i % b.wide) + 0.5) * LOT, z: z + (Math.floor(i / b.wide) + 0.5) * LOT }));
    x += w + STREET; width = Math.max(width, x - STREET); row = Math.max(row, d);
  }
  const depth = z + row; for (const p of [...areas, ...plots]) { p.x -= width / 2; p.z -= depth / 2; }
  return { areas, plots, width, depth };
}

/** Rings around the main piece: each ring hangs off the one inside it, and stays in its part of the circle. A crowded ring gets more rows. */
export function netPlan(list: { key: string; parent: string | null }[]) {
  const GAP = 1.9, STEP = 3, under = new Map<string | null, string[]>(); for (const n of list) under.set(n.parent, [...(under.get(n.parent) ?? []), n.key]);
  const turn = new Map<string, number>(), rings: string[][] = [], top = under.get(null) ?? []; let leaf = 0;
  const walk = (key: string, level: number): number => {
    (rings[level] ??= []).push(key); const kids = (under.get(key) ?? []).map((k) => walk(k, level + 1));
    const at = kids.length ? (kids[0] + kids[kids.length - 1]) / 2 : leaf++; turn.set(key, at); return at;
  };
  // With several main pieces the middle stays empty.
  if (top.length > 1) rings[0] = []; top.forEach((k) => walk(k, top.length > 1 ? 1 : 0));
  // The empty places keep the last row away from the first.
  const slots = leaf > 12 ? leaf + 3 : Math.max(1, leaf), spots = new Map<string, { x: number; z: number; level: number }>(); let reach = 0;
  rings.forEach((keys, level) => {
    if (!level) { keys.forEach((k) => spots.set(k, { x: 0, z: 0, level })); return; }
    const angle = (k: string) => (turn.get(k)! / slots) * Math.PI * 2, near = (a: string, b: string) => { const d = Math.abs(angle(a) - angle(b)); return Math.min(d, Math.PI * 2 - d); };
    const least = (rows: number) => Math.max(reach + STEP, ...keys.map((k, i) => { const next = keys[i + rows] ?? keys[i % rows]; return next === k ? 0 : GAP / (2 * Math.sin(near(k, next) / 2)); }));
    let rows = 1; while (rows < 4 && least(rows) > (reach + STEP) * 1.3) rows++;
    const r = least(rows); keys.forEach((k, i) => { const own = r + (i % rows) * GAP; spots.set(k, { x: Math.cos(angle(k)) * own, z: Math.sin(angle(k)) * own, level }); });
    reach = r + (Math.min(rows, keys.length) - 1) * GAP;
  });
  return { spots: list.map((n) => spots.get(n.key)!), reach, levels: rings.length };
}

/** Which labels can stand on the screen without covering each other. The first ones win, so the most important come first. */
export function uncrowd(boxes: { x: number; y: number; w: number; h: number }[]) {
  const kept: typeof boxes = [];
  return boxes.map((b) => { const free = kept.every((k) => Math.abs(k.x - b.x) * 2 >= k.w + b.w || Math.abs(k.y - b.y) * 2 >= k.h + b.h); if (free) kept.push(b); return free; });
}
