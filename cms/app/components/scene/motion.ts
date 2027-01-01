/** Movement that is worked out by rules instead of along a fixed path. No drawing here, so it can be tested without a screen. */
export type P = [number, number, number];
const SMALL = 1 / 120;

/** Inverse kinematics: bends a chain of stiff parts until its end is at `to`. The foot stays where it is. A target that is too far away gets a straight arm. */
export function reach(rest: P[], to: P, rounds = 40): P[] {
  const at = rest.map((p) => [...p] as P), last = at.length - 1, long = at.slice(1).map((p, i) => Math.hypot(p[0] - at[i][0], p[1] - at[i][1], p[2] - at[i][2]));
  // Puts joint b at its own distance from joint a, in the direction it already is.
  const pull = (a: P, b: P, far: number) => { const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], n = Math.hypot(...d); if (n < 1e-9) { b[0] = a[0]; b[1] = a[1] + far; b[2] = a[2]; } else for (let k = 0; k < 3; k++) b[k] = a[k] + (d[k] / n) * far; };
  for (let r = 0; r < rounds; r++) {
    at[last] = [...to]; for (let i = last - 1; i >= 0; i--) pull(at[i + 1], at[i], long[i]);
    at[0] = [...rest[0]]; for (let i = 1; i <= last; i++) pull(at[i - 1], at[i], long[i - 1]);
    if (Math.hypot(at[last][0] - to[0], at[last][1] - to[1], at[last][2] - to[2]) < 1e-4) break;
  }
  return at;
}

/** Moves numbers towards where they should be: quickly, and never past it. */
export function spring(at: number[], speed: number[], to: number[], seconds: number, stiff = 6) {
  for (let n = Math.ceil(seconds / SMALL), t = seconds / n; n > 0; n--) for (let i = 0; i < at.length; i++) { speed[i] += (stiff * stiff * (to[i] - at[i]) - 2 * stiff * speed[i]) * t; at[i] += speed[i] * t; }
}

/** Sparks with weight and speed. They slow down in the air and bounce off the floor and a dome around the middle. */
export function sparks(most: number) {
  const at = new Float32Array(most * 3), go = new Float32Array(most * 3), left = new Float32Array(most); let next = 0, seed = 1;
  const any = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  return {
    at, /** Seconds each spark still has. */ left,
    /** Throws `count` sparks from a place, away from the middle. */
    burst(from: P, count: number) {
      const away = Math.atan2(from[2], from[0]);
      for (; count > 0; count--) { const a = away + (any() - 0.5) * 2.4, v = 1.2 + any() * 2.2; at.set(from, next * 3); go.set([Math.cos(a) * v, 0.8 + any() * 2.6, Math.sin(a) * v], next * 3); left[next] = 0.7 + any() * 0.7; next = (next + 1) % most; }
    },
    step(seconds: number, floor: number, dome: { wide: number; tall: number }) {
      for (let n = Math.ceil(seconds / SMALL), t = seconds / n; n > 0; n--) for (let i = 0; i < most; i++) {
        if (left[i] <= 0) continue; left[i] -= t; const j = i * 3, slow = Math.exp(-0.9 * t);
        go[j + 1] -= 6.5 * t; for (let k = 0; k < 3; k++) { go[j + k] *= slow; at[j + k] += go[j + k] * t; }
        const x = at[j] / dome.wide, y = at[j + 1] / dome.tall, z = at[j + 2] / dome.wide, deep = Math.hypot(x, y, z);
        if (deep < 1 && deep > 0) {
          const nx = x / dome.wide, ny = y / dome.tall, nz = z / dome.wide, size = Math.hypot(nx, ny, nz), into = (go[j] * nx + go[j + 1] * ny + go[j + 2] * nz) / size;
          for (let k = 0; k < 3; k++) at[j + k] /= deep;
          if (into < 0) [nx, ny, nz].forEach((v, k) => { go[j + k] -= 1.5 * into * v / size; });
        }
        if (at[j + 1] < floor) { at[j + 1] = floor; go[j + 1] = Math.abs(go[j + 1]) * 0.45; go[j] *= 0.7; go[j + 2] *= 0.7; }
      }
    },
  };
}
