import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Tone } from "./flow";
import { dots, netPlan, uncrowd } from "./places";
import { beam, createStage, particles } from "./stage";
import { brushed, drawn, GLOW, plate } from "./textures";

export type Shape = { key: string; parent: string | null; kind: string };
/** `flow` is measured Mbps on the cable to the piece above: null when nothing was measured. `lit` marks the way to something that was looked for. */
export type Knot = { key: string; name: string; tone: Tone; says: string[]; flow: number | null; sockets?: { total: number; up: number } | null; lit?: boolean; dim?: boolean };

const box = (w: number, h: number, d: number, y: number, x = 0, z = 0) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return g; };
const round = (top: number, bottom: number, h: number, y: number, sides = 36) => { const g = new THREE.CylinderGeometry(top, bottom, h, sides); g.translate(0, y, 0); return g; };
const ball = (r: number, y: number, flat = 1) => { const g = new THREE.SphereGeometry(r, 32, 20); g.scale(1, flat, 1); g.translate(0, y, 0); return g; };
const hoop = (r: number, y: number, lean: number) => { const g = new THREE.TorusGeometry(r, 0.018, 8, 48); g.rotateX(lean); g.translate(0, y, 0); return g; };
const slits = (w: number, y: number, z: number) => Array.from({ length: 5 }, (_, i) => box(0.05, 0.14, 0.02, y, -w / 2 + 0.12 + i * 0.1, z));
const floors = (n: number) => Array.from({ length: n }, (_, i) => box(0.6, 0.07, 0.6, 0.24 + i * 0.17));
/** The light parts and the dark parts of each kind, and where its label stands. */
const MODEL: Record<string, () => [light: THREE.BufferGeometry[], dark: THREE.BufferGeometry[], high: number]> = {
  switch: () => [[box(1.36, 0.36, 0.78, 0.26)], [box(1.1, 0.02, 0.46, 0.45, 0, -0.08)], 0.5],
  ap: () => [[round(0.05, 0.05, 0.42, 0.28), ball(0.42, 0.52, 0.32)], [round(0.3, 0.34, 0.08, 0.08), hoop(0.42, 0.52, Math.PI / 2)], 0.72],
  controller: () => [[box(0.86, 0.6, 0.62, 0.38)], [...slits(0.86, 0.38, 0.32), round(0.02, 0.02, 0.44, 0.88)], 1.1],
  router: () => [[box(0.96, 0.44, 0.66, 0.3)], [...slits(0.96, 0.3, 0.34), box(0.7, 0.02, 0.4, 0.53)], 0.62],
  gateway: () => [[box(1.2, 0.56, 0.86, 0.36)], [...slits(1.2, 0.36, 0.44), box(0.9, 0.02, 0.56, 0.65)], 0.74],
  isp: () => [[ball(0.44, 0.62)], [hoop(0.47, 0.62, Math.PI / 2), hoop(0.47, 0.62, 0.35), round(0.2, 0.3, 0.14, 0.1)], 1.14],
  other: () => [[box(0.62, 0.42, 0.52, 0.29)], [box(0.4, 0.02, 0.3, 0.51)], 0.6],
  hub: () => [[round(0.62, 0.72, 0.3, 0.23), round(0.4, 0.4, 0.3, 0.52)], [hoop(0.52, 0.72, Math.PI / 2), hoop(0.7, 0.38, Math.PI / 2)], 0.86],
  REGION: () => [[ball(0.5, 0.68)], [hoop(0.53, 0.68, Math.PI / 2), hoop(0.53, 0.68, 0.35), hoop(0.53, 0.68, -0.6), round(0.24, 0.34, 0.14, 0.1)], 1.26],
  CLIENT: () => [[box(0.96, 0.5, 0.7, 0.33)], [box(0.98, 0.05, 0.72, 0.33), box(0.6, 0.03, 0.4, 0.59)], 0.68],
  BRAND: () => [[round(0.44, 0.44, 0.46, 0.31, 6)], [round(0.3, 0.3, 0.05, 0.55, 6)], 0.64],
  GROUP: () => [[round(0.46, 0.52, 0.26, 0.21)], [hoop(0.47, 0.24, Math.PI / 2)], 0.42],
  hotel: () => [[box(0.56, 0.86, 0.56, 0.51)], floors(4), 1.02],
};

/** What hangs off what, in rings around the main piece. Dots on a cable are measured traffic. */
export function netScene(host: HTMLElement, shape: Shape[], on: { over: (id: string | null, at: { x: number; y: number }) => void; open: (id: string) => void }, still: boolean) {
  const plan = netPlan(shape), R = Math.max(3.2, plan.reach), n = shape.length, at = new Map(shape.map((s, i) => [s.key, i]));
  const stage = createStage(host, { still, fov: 26, wide: 1.9, ground: R * 6, shadow: R * 1.5, corner: 0.4 }), { scene } = stage;
  const surface = (times: number) => { const s = brushed(); for (const t of Object.values(s)) t.repeat.set(times, times); return s; };
  const metal = new THREE.MeshStandardMaterial({ color: 0x8b99a8, metalness: 0.74, ...surface(0.5), normalScale: new THREE.Vector2(0.45, 0.45) }), dark = new THREE.MeshStandardMaterial({ color: 0x1b2530, metalness: 0.6, roughness: 0.4 });
  const bench = new THREE.Mesh(new THREE.PlaneGeometry(R * 16, R * 16), new THREE.MeshStandardMaterial({ color: 0x3a434e, metalness: 0.2, ...surface(R * 2.6), normalScale: new THREE.Vector2(0.12, 0.12) })); bench.rotation.x = -Math.PI / 2; bench.receiveShadow = true; scene.add(bench);

  // One mesh for each kind, however many there are of it.
  const put = new THREE.Object3D(), high = new Float32Array(n), kinds = new Map<string, number[]>(); shape.forEach((s, i) => { const k = MODEL[s.kind] ? s.kind : "other"; kinds.set(k, [...(kinds.get(k) ?? []), i]); });
  const many = (g: THREE.BufferGeometry, m: THREE.Material, of: number[], y = 0) => { const o = new THREE.InstancedMesh(g, m, of.length); of.forEach((i, j) => { put.position.set(plan.spots[i].x, y, plan.spots[i].z); put.updateMatrix(); o.setMatrixAt(j, put.matrix); }); o.computeBoundingSphere(); scene.add(o); return o; };
  const bodies = [...kinds].flatMap(([k, of]) => { const [light, black, top] = MODEL[k](); for (const i of of) high[i] = top; return [[light, metal], [black, dark]].map(([g, m]) => { const o = many(mergeGeometries((g as THREE.BufferGeometry[]).map((x) => x.toNonIndexed()))!, m as THREE.Material, of); o.castShadow = o.receiveShadow = true; return { o, of }; }); });
  const every = shape.map((_, i) => i), rings = n ? many(new THREE.TorusGeometry(0.84, 0.03, 8, 56).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial(), every, 0.05) : null, hits = n ? many(box(1.6, 1.3, 1.3, 0.65), new THREE.MeshBasicMaterial({ visible: false }), every) : null;
  const mark = new THREE.Mesh(new THREE.TorusGeometry(0.98, 0.03, 8, 56).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.7, 1.9, 2.3) })); mark.visible = false; scene.add(mark);

  // The front of a switch shows how many of its sockets are in use, not which.
  const fronts = new Map<number, THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>>();
  for (const i of kinds.get("switch") ?? []) { const p = plan.spots[i], f = new THREE.Mesh(new THREE.PlaneGeometry(1.22, 0.24), new THREE.MeshBasicMaterial({ color: 0xffffff })); f.position.set(p.x, 0.26, p.z + 0.393); scene.add(f); fronts.set(i, f); }
  const front = (k: Knot) => drawn(488, 96, (c) => {
    c.fillStyle = "#0a0f15"; c.fillRect(0, 0, 488, 96); const total = Math.min(48, k.sockets?.total ?? 24), up = k.sockets ? Math.round((k.sockets.up / Math.max(1, k.sockets.total)) * total) : 0, across = Math.max(12, Math.ceil(total / 2)), w = 472 / across;
    for (let s = 0; s < total; s++) { const x = 8 + Math.floor(s / 2) * w, y = s % 2 ? 52 : 10; c.fillStyle = "#26323e"; c.fillRect(x + 2, y, w - 4, 34); c.fillStyle = s < up ? "#4dffa0" : "#101820"; c.fillRect(x + w * 0.3, y + 6, w * 0.4, 8); } });

  type Wire = { line: THREE.QuadraticBezierCurve3; skin: THREE.MeshStandardMaterial };
  const wires = new Map<number, Wire>();
  shape.forEach((s, i) => {
    const up = s.parent === null ? undefined : at.get(s.parent); if (up === undefined) return;
    const a = plan.spots[up], b = plan.spots[i], far = Math.hypot(a.x - b.x, a.z - b.z), from = new THREE.Vector3(a.x, high[up] * 0.72, a.z), to = new THREE.Vector3(b.x, high[i] * 0.72, b.z);
    const line = new THREE.QuadraticBezierCurve3(from, from.clone().lerp(to, 0.5).setY(Math.max(from.y, to.y) + far * 0.2), to), skin = new THREE.MeshStandardMaterial({ roughness: 0.4 });
    const tube = new THREE.Mesh(new THREE.TubeGeometry(line, 32, 0.05, 8), skin); tube.castShadow = true; scene.add(tube); wires.set(i, { line, skin });
  });

  const phone = host.clientWidth < 600, wide = phone ? 150 : 180, signs = shape.map((_, i) => stage.sign(new THREE.SpriteMaterial({ depthTest: false }), new THREE.Vector3(plan.spots[i].x, high[i] + 0.12, plan.spots[i].z), wide, wide * 0.1875));
  const cone = beam(12, R * 0.9, 0xbfd4ff, 0.14); cone.position.set(0, 11, -0.5); scene.add(cone); const key = new THREE.SpotLight(0xdfe9ff, 900 * (R / 6.2) ** 2, R * 10, 0.95, 0.85, 2); key.position.set(-R * 0.3, 11 * Math.max(1, R / 6.2), R * 0.7); scene.add(key, key.target);

  // Waves over an access point that answers.
  const points = kinds.get("ap") ?? [], waves = points.length ? new THREE.InstancedMesh(new THREE.TorusGeometry(1, 0.022, 6, 48).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }), points.length * 2) : null;
  if (waves) { waves.frustumCulled = false; scene.add(waves); }
  const shown: string[] = [];
  let list = new Map<string, Knot>(), flow: { line: Wire["line"]; i: number; n: number; back: boolean }[] = []; const tint = new THREE.Color();
  const traffic = particles(400, 0x8fd0ff, (i, t, v) => { const f = flow[i]; if (!f) return 0; const k = (t * 0.22 + f.i / f.n) % 1; f.line.getPoint(f.back ? 1 - k : k, v); v.y += 0.05; return 0.17 * Math.min(1, k * 10, (1 - k) * 10); });
  traffic.points.renderOrder = 4; scene.add(traffic.points);
  const stop = stage.tick((time) => {
    tidy();
    (traffic.points.material as THREE.ShaderMaterial).uniforms.scale.value = host.clientHeight * stage.renderer.getPixelRatio() * 2; traffic.step(still ? 1 : time); let calling = false;
    if (waves) { points.forEach((i, j) => { for (const w of [0, 1]) { const k = still ? 0.35 + w * 0.3 : (time * 0.4 + w / 2 + j * 0.17) % 1, s = list.get(shape[i].key), live = s && s.tone !== "bad" && s.tone !== "none" && !s.dim, p = plan.spots[i]; calling ||= !!live; put.position.set(p.x, 0.56 + k * 0.3, p.z); put.scale.setScalar(live ? 0.42 + k * 0.6 : 0); put.updateMatrix(); waves.setMatrixAt(j * 2 + w, put.matrix); waves.setColorAt(j * 2 + w, tint.set(0x6fc3ff).multiplyScalar((1 - k) * 0.9)); } });
      put.scale.setScalar(1); waves.instanceMatrix.needsUpdate = true; waves.instanceColor!.needsUpdate = true; }
    return !still && (flow.length > 0 || calling);
  });

  let over = -1, seenFrom = "";
  const RANK: Record<Tone, number> = { bad: 2, warn: 3, ok: 5, none: 6 };
  /** Names that would cover each other give way to what matters more: what is pointed at, what was looked for, the main pieces, then faults. */
  const tidy = () => {
    const from = [...stage.camera.matrixWorld.elements, host.clientWidth, over, shown.join()].join(); if (from === seenFrom) return; seenFrom = from;
    const rank = (i: number) => { const k = list.get(shape[i].key); return i === over ? 0 : k?.lit ? 1 : plan.spots[i].level < 1 ? 1.5 : k?.dim ? 9 : RANK[k?.tone ?? "none"] + plan.spots[i].level / 10; };
    const order = shape.map((_, i) => i).filter(named).sort((a, b) => rank(a) - rank(b));
    const free = uncrowd(order.map((i) => ({ ...stage.spot(signs[i].position), w: Math.min(1, (136 + (list.get(shape[i].key)?.name.length ?? 0) * 26) / 640) * wide - 6, h: wide * 0.1875 + 2 })));
    signs.forEach((s) => { s.visible = false; }); order.forEach((i, j) => { signs[i].visible = free[j]; });
  };
  /** A large map would be all labels: there, only what needs someone is named. Pointing at a piece names it. */
  const named = (i: number) => { const k = list.get(shape[i].key); return i === over || !!k?.lit || (!k?.dim && (n <= (phone ? 8 : 24) || (k?.tone !== "ok" && k?.tone !== "none") || plan.spots[i].level < 1)); };
  const point = (i: number, where = { x: 0, y: 0 }) => { if (i !== over) { over = i; mark.visible = i >= 0; if (i >= 0) mark.position.set(plan.spots[i].x, 0.06, plan.spots[i].z); stage.draw(); } on.over(i < 0 ? null : shape[i].key, where); };
  if (hits) stage.hand((e) => stage.pick(e, [hits])?.instanceId ?? null, (i, where) => point(i ?? -1, where), (i) => on.open(shape[i].key));
  const c = stage.controls, far = R * 3.5 + 3.5; c.minPolarAngle = 0.25; c.maxPolarAngle = 1.4;
  const steer = stage.steer(new THREE.Vector3(-far * 0.7, far * 0.95, far * 0.8), new THREE.Vector3(0, far * 0.68, far * 0.74), new THREE.Vector3(0, 0, R * 0.04));
  stage.hour(17.2, false); stage.sun.intensity = 1.3; stage.sun.position.set(8, 14, 10); scene.environmentIntensity = 0.85; scene.background = new THREE.Color(0x111a24); scene.fog = new THREE.Fog(0x111a24, far * 1.35, far * 3);
  stage.grade({ exposure: 1, lift: [0.004, 0.008, 0.018], gain: [0.97, 1, 1.06], saturation: 1.1, shafts: 0 });

  return {
    update(next: Knot[]) {
      list = new Map(next.map((k) => [k.key, k])); const most = Math.max(1, ...next.map((k) => k.flow ?? 0));
      for (const { o, of } of bodies) { of.forEach((i, j) => o.setColorAt(j, tint.setScalar(list.get(shape[i].key)?.dim ? 0.3 : 1))); o.instanceColor!.needsUpdate = true; }
      shape.forEach((s, i) => {
        const k = list.get(s.key); if (!k) return;
        rings!.setColorAt(i, k.lit ? tint.setRGB(0.7, 1.9, 2.6) : tint.set(GLOW[k.tone]).multiplyScalar(k.dim ? 0.2 : 2.2));
        const wire = wires.get(i)?.skin; if (wire) { wire.color.set(k.lit ? 0x39c6ff : k.tone === "bad" ? 0x9c2d25 : k.flow === null ? 0x55626f : 0x2c6bd6).multiplyScalar(k.dim ? 0.3 : 1); wire.emissive.set(k.lit ? 0x1c9fe0 : 0); wire.emissiveIntensity = 1.6; }
        const look = [k.name, k.tone, k.dim, k.sockets?.up, k.sockets?.total].join("|"), sign = signs[i];
        if (shown[i] !== look) { shown[i] = look; sign.material.map?.dispose(); sign.material.map = plate(k.name, 0, undefined, k.tone); sign.material.opacity = k.dim ? 0.35 : 1; sign.material.needsUpdate = true;
          const f = fronts.get(i); if (f) { f.material.map?.dispose(); f.material.map = front(k); f.material.color.setScalar(k.dim ? 0.3 : 1.25); f.material.needsUpdate = true; } }
      });
      if (rings) rings.instanceColor!.needsUpdate = true;
      flow = next.flatMap((k) => { const wire = wires.get(at.get(k.key) ?? -1), count = k.dim ? 0 : Math.min(dots(k.flow), Math.max(1, Math.round(3 + ((k.flow ?? 0) / most) * 11))); return wire ? Array.from({ length: count }, (_, i) => ({ line: wire.line, i, n: count, back: i % 2 === 1 })) : []; }).slice(0, 400);
      stage.draw();
    },
    /** The one a keyboard is on. */
    point(id: string | null) { const i = id === null ? -1 : at.get(id) ?? -1; point(i, i < 0 ? undefined : stage.spot(new THREE.Vector3(plan.spots[i].x, high[i], plan.spots[i].z))); },
    ...steer,
    end() { stop(); stage.end(); },
  };
}
