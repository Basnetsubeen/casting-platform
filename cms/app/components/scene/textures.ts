import * as THREE from "three";
import type { Tone } from "./flow";
import type { Sun } from "./places";

const hash = (x: number, y: number) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
/** Smooth noise that repeats every `wrap` cells, so tiles have no seam. */
function noise(x: number, y: number, wrap: number, across = wrap) {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const at = (a: number, b: number) => hash(((a % across) + across) % across, ((b % wrap) + wrap) % wrap);
  return (at(xi, yi) * (1 - u) + at(xi + 1, yi) * u) * (1 - v) + (at(xi, yi + 1) * (1 - u) + at(xi + 1, yi + 1) * u) * v;
}
const rough = (x: number, y: number, wrap: number, steps = 4) => { let sum = 0, size = 0.5, w = wrap; for (let i = 0; i < steps; i++) { sum += size * noise(x * (w / wrap), y * (w / wrap), w); size /= 2; w *= 2; } return sum; };

export type Surface = { normalMap: THREE.Texture; roughnessMap: THREE.Texture };
/** Repeats a surface this many times across and down. */
export const tiled = (s: Surface, x: number, y = x) => { for (const t of Object.values(s)) t.repeat.set(x, y); return s; };
/** A normal map and a roughness map from one drawing of heights. `at` gives [height, roughness], both 0 to 1, for a place on the tile. */
function surface(size: number, depth: number, at: (u: number, v: number) => [number, number]): Surface {
  const high = new Float32Array(size * size), normal = new Uint8Array(size * size * 4), dull = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const [h, r] = at(x / size, y / size), i = y * size + x;
    high[i] = h; dull.set([255, Math.round(r * 255), 0, 255], i * 4);
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const h = (a: number, b: number) => high[((b + size) % size) * size + ((a + size) % size)];
    const dx = (h(x - 1, y) - h(x + 1, y)) * depth, dy = (h(x, y - 1) - h(x, y + 1)) * depth, l = Math.hypot(dx, dy, 1);
    normal.set([(dx / l * 0.5 + 0.5) * 255, (dy / l * 0.5 + 0.5) * 255, (1 / l * 0.5 + 0.5) * 255, 255], (y * size + x) * 4);
  }
  const make = (data: Uint8Array) => {
    const t = new THREE.DataTexture(data, size, size);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;
    return t;
  };
  return { normalMap: make(normal), roughnessMap: make(dull) };
}

/** Stone slabs with a groove between them. Every slab is a little different. */
export const slabs = (across: number, down: number, wet = 0) => surface(256, 5, (u, v) => {
  const row = Math.floor(v * down), x = u * across + (row % 2) * 0.5, fx = x - Math.floor(x), fy = v * down - row;
  const edge = Math.min(fx * (256 / across), (1 - fx) * (256 / across), fy * (256 / down), (1 - fy) * (256 / down)), groove = Math.min(1, edge / 2.5);
  const own = hash(Math.floor(x) % across, row), grain = rough(u * 32, v * 32, 32);
  const puddle = wet && Math.max(0, rough(u * 4, v * 4, 4) - 0.42) * 3 * wet;
  return [groove * 0.75 + (puddle ? 0 : grain * 0.12) + own * 0.06, Math.min(1, Math.max(0.06, 0.55 + own * 0.2 + grain * 0.2 - puddle))];
});
/** Brushed metal: long scratches one way, and the smudges hands leave. */
export const brushed = () => surface(256, 1.1, (u, v) => {
  const line = noise(u * 3, v * 180, 180, 3) * 0.6 + noise(u * 9, v * 90, 90, 9) * 0.4, smudge = rough(u * 5, v * 5, 5);
  return [line, 0.3 + line * 0.14 + smudge * 0.26];
});

/** A sky in high dynamic range for an hour of the day, wrapped around the scene. The sun is many times brighter than white, so it lights and reflects like one. */
export function skyAt(sun: Sun, cloud: number | null = null): THREE.DataTexture {
  const w = 512, h = 256, data = new Float32Array(w * h * 4), day = Math.max(0, Math.min(1, sun.y * 3 + 0.35)), dusk = Math.exp(-((sun.y - 0.04) ** 2) / 0.035);
  const mix = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);
  const top = mix([0.012, 0.022, 0.06], [0.1, 0.27, 0.72], day), low = mix(mix([0.05, 0.075, 0.15], [0.46, 0.64, 0.92], day), [1.25, 0.52, 0.22], dusk * 0.85), ground = mix([0.02, 0.025, 0.035], [0.2, 0.21, 0.22], day);
  // Measured clouds: a clear sky has none, a covered one is grey all over and hides the sun.
  const grey = cloud ?? 0, more = cloud === null ? 0 : cloud * 0.62 - 0.2, lit = mix(mix(mix([0.06, 0.08, 0.14], [1.15, 1.17, 1.2], day), [1.7, 0.72, 0.42], dusk * 0.8), mix([0.03, 0.035, 0.05], [0.5, 0.53, 0.58], day), grey * 0.85);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    // Matches how three.js reads a wrapped picture: the middle column is -z turned to +x.
    const a = (x / w - 0.5) * Math.PI * 2, e = (y / h - 0.5) * Math.PI, dy = Math.sin(e), dx = Math.cos(e) * Math.cos(a), dz = Math.cos(e) * Math.sin(a);
    let c = dy < 0 ? mix(low.map((v) => v * 0.55), ground, Math.min(1, -dy * 6)) : mix(low, top, Math.pow(dy, 0.45));
    const near = dx * sun.x + dy * sun.y + dz * sun.z;
    if (dy > 0) {
      const puff = Math.max(0, rough((x / w) * 14, (dy + 0.12) * 11, 14, 5) - 0.5 + more) * 3.4 * Math.min(1, dy * 5);
      c = mix(c, lit.map((v) => v * (0.72 + Math.max(0, near) * 0.5)), Math.min(0.85 + grey * 0.13, puff));
      if (day < 0.3 && hash(x, y) > 0.9978 && puff < 0.1) c = c.map((v) => v + (1 - day * 3) * (0.4 + hash(y, x) * 1.4));
      const glow = Math.pow(Math.max(0, near), 24) * 0.9 + Math.pow(Math.max(0, near), 220) * 4, disc = near > 0.9992 ? 90 : 0, warm = [1, 0.86 - dusk * 0.3, 0.66 - dusk * 0.38];
      if (sun.y > -0.05) c = c.map((v, i) => v + (glow + disc) * warm[i] * Math.max(0.15, day) * (1 - grey * 0.96));
      // The moon stands where the sun was twelve hours ago.
      const moon = -dx * sun.x - dy * sun.y + dz * sun.z;
      if (sun.y < -0.05) c = c.map((v, i) => v + (moon > 0.9993 ? 7 * (1 - grey) : 0) * [0.9, 0.95, 1][i] + Math.pow(Math.max(0, moon), 60) * 0.14);
    }
    data.set([...c, 1], (y * w + x) * 4);
  }
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  t.mapping = THREE.EquirectangularReflectionMapping; t.magFilter = t.minFilter = THREE.LinearFilter; t.wrapS = THREE.RepeatWrapping; t.colorSpace = THREE.LinearSRGBColorSpace; t.needsUpdate = true;
  return t;
}

/** Text or a sign drawn on a canvas. */
export function drawn(width: number, height: number, draw: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height; draw(canvas.getContext("2d")!);
  const t = new THREE.CanvasTexture(canvas); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}

/** The colour and the sign of each state. */
export const GLOW: Record<Tone, number> = { ok: 0x35e07a, warn: 0xffa51f, bad: 0xff3b2e, none: 0x7d8b99 };
const MARK: Record<Tone, [string, string, string]> = { ok: ["✓", "#1f7a44", "#fff"], warn: ["!", "#ffb02e", "#2b1a00"], bad: ["×", "#c2261d", "#fff"], none: ["?", "#5b6876", "#fff"] };
/** A round sign with the shape that goes with a state. */
export const badge = (tone: Tone) => drawn(96, 96, (c) => { const [word, back, ink] = MARK[tone]; c.fillStyle = back; c.strokeStyle = "#fff"; c.lineWidth = 7; c.beginPath(); c.arc(48, 48, 42, 0, 7); c.fill(); c.stroke(); c.fillStyle = ink; c.font = "bold 62px system-ui, sans-serif"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(word, 48, 52); });
/** A label, only as wide as its words. On a side it starts at its stand and grows away from the middle. */
export const plate = (text: string, side: -1 | 0 | 1, note?: string, tone?: Tone) => drawn(640, note === undefined ? 120 : 176, (c) => {
  const big = "650 54px system-ui, sans-serif", small = "500 44px system-ui, sans-serif", indent = tone ? 104 : 28, second = note || "No reading"; c.font = big; let w = indent + c.measureText(text).width + 32; c.font = small; if (note !== undefined) w = Math.max(w, c.measureText(second).width + 60);
  w = Math.min(632, w); const x = side > 0 ? 4 : side < 0 ? 636 - w : 320 - w / 2; c.fillStyle = "#0c131bdd"; c.beginPath(); c.roundRect(x, 4, w, c.canvas.height - 8, 26); c.fill(); c.textBaseline = "middle";
  if (tone) { const [sign, back, ink] = MARK[tone]; c.fillStyle = back; c.beginPath(); c.arc(x + 54, 60, 34, 0, 7); c.fill(); c.fillStyle = ink; c.font = "bold 50px system-ui, sans-serif"; c.textAlign = "center"; c.fillText(sign, x + 54, 63); }
  c.textAlign = "left"; c.fillStyle = "#fff"; c.font = big; c.fillText(text, x + indent, 62, w - indent - 24); if (note !== undefined) { c.fillStyle = "#c6d3df"; c.font = small; c.fillText(second, x + 28, 132, w - 52); } });
