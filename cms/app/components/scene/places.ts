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

/** Where the sun is at an hour of the day (0 to 24), as a direction. In front of the hotel at noon, behind it when it is low. Below the horizon at night. */
export function sunAt(hour: number): { x: number; y: number; z: number } {
  const turn = ((hour - 6) / 12) * Math.PI, up = Math.sin(turn) * 0.95, across = Math.cos(turn);
  const z = up < 0 ? -0.9 - up * 0.9 : -0.9 + up * 1.65, size = Math.hypot(across, up, z);
  return { x: across / size, y: up / size, z: z / size };
}

/** Dots on a cable for a measured speed. None when nothing was measured or nothing moves. */
export const dots = (mbps: number | null | undefined) => (!mbps || mbps < 0 ? 0 : Math.min(14, Math.max(1, Math.round(2 + Math.log10(mbps) * 3.5))));
