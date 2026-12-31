import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { dots, flowPlan } from "./places";
import { beam, createStage, particles, translucent } from "./stage";
import { brushed, drawn } from "./textures";

export type Tone = "ok" | "warn" | "bad" | "none";
/** `flow` is measured Mbps: null when nothing was measured. `stopped` counts harmful connections that were blocked. No `tone` means the state isn't part of this picture. */
export type Stop = { id: string; name: string; note: string; side: "in" | "out"; tone?: Tone; flow: number | null; stopped?: number; dim?: boolean };
const GLOW: Record<Tone, number> = { ok: 0x35e07a, warn: 0xffa51f, bad: 0xff3b2e, none: 0x7d8b99 }, MARK: Record<Tone, [string, string, string]> = { ok: ["✓", "#1f7a44", "#fff"], warn: ["!", "#ffb02e", "#2b1a00"], bad: ["×", "#c2261d", "#fff"], none: ["?", "#5b6876", "#fff"] };

/** What comes in, the device, and what goes out. Dots on a link are measured traffic. Red dots end at the device: that is what it blocked. */
export function flowScene(host: HTMLElement, stops: Stop[], centre: string, on: { over: (id: string | null, at: { x: number; y: number }) => void; open: (id: string) => void }, still: boolean) {
  const ins = stops.filter((s) => s.side === "in"), outs = stops.filter((s) => s.side === "out"), plan = flowPlan(ins.length, outs.length), R = plan.reach;
  const stage = createStage(host, { still, fov: 26, wide: 2, ground: R * 6, shadow: R * 1.6, corner: 0.4 }), { scene } = stage;
  const own = (g: THREE.BufferGeometry, m: THREE.Material, shadow = true) => { const o = new THREE.Mesh(g, m); o.castShadow = shadow; o.receiveShadow = true; scene.add(o); return o; };
  const surface = (n: number) => { const s = brushed(); for (const t of Object.values(s)) t.repeat.set(n, n); return s; };
  const metal = new THREE.MeshStandardMaterial({ color: 0x7d8c9a, metalness: 0.78, ...surface(0.5), normalScale: new THREE.Vector2(0.45, 0.45) }), dark = new THREE.MeshStandardMaterial({ color: 0x1b2530, metalness: 0.6, roughness: 0.4 });
  const bench = own(new THREE.PlaneGeometry(R * 16, R * 16), new THREE.MeshStandardMaterial({ color: 0x3a434e, metalness: 0.2, ...surface(16), normalScale: new THREE.Vector2(0.12, 0.12) }), false); bench.rotation.x = -Math.PI / 2;

  // The device, under a thin dome when it stops something.
  const box = own(new THREE.BoxGeometry(3, 0.62, 1.7), metal); box.position.y = 0.43;
  const slots = own(mergeGeometries([...Array.from({ length: 16 }, (_, i) => { const g = new THREE.BoxGeometry(0.05, 0.02, 0.9); g.translate(-1.2 + i * 0.16, 0.745, -0.2); return g; }), ...Array.from({ length: 6 }, (_, i) => { const g = new THREE.BoxGeometry(0.26, 0.2, 0.03); g.translate(-1.1 + i * 0.36, 0.42, 0.85); return g; })])!, dark, false); slots.receiveShadow = false;
  const phone = host.clientWidth < 600, brief = phone || Math.max(ins.length, outs.length) > 6, wide = phone ? 150 : brief ? 170 : 200;
  // Only as wide as its words. It starts at the stand and grows away from the device.
  const name = (text: string, side: -1 | 0 | 1, note?: string, tone?: Tone) => drawn(640, note === undefined ? 120 : 176, (c) => {
    const big = "650 54px system-ui, sans-serif", small = "500 44px system-ui, sans-serif", indent = tone ? 104 : 28, second = note || "No reading"; c.font = big; let w = indent + c.measureText(text).width + 32; c.font = small; if (note !== undefined) w = Math.max(w, c.measureText(second).width + 60);
    w = Math.min(632, w); const x = side > 0 ? 4 : side < 0 ? 636 - w : 320 - w / 2; c.fillStyle = "#0c131bdd"; c.beginPath(); c.roundRect(x, 4, w, c.canvas.height - 8, 26); c.fill(); c.textBaseline = "middle";
    if (tone) { const [sign, back, ink] = MARK[tone]; c.fillStyle = back; c.beginPath(); c.arc(x + 54, 60, 34, 0, 7); c.fill(); c.fillStyle = ink; c.font = "bold 50px system-ui, sans-serif"; c.textAlign = "center"; c.fillText(sign, x + 54, 63); }
    c.textAlign = "left"; c.fillStyle = "#fff"; c.font = big; c.fillText(text, x + indent, 62, w - indent - 24); if (note !== undefined) { c.fillStyle = "#c6d3df"; c.font = small; c.fillText(second, x + 28, 132, w - 52); } });
  stage.sign(new THREE.SpriteMaterial({ map: name(centre, 0), depthTest: false }), new THREE.Vector3(0, 1.05, 0), wide, wide * 0.1875);
  const dome = own(new THREE.SphereGeometry(2.3, 48, 24, 0, Math.PI * 2, 0, Math.PI / 2), translucent(new THREE.MeshPhysicalMaterial({ color: 0x9fc4ff, roughness: 0.12, transparent: true, opacity: 0.14, depthWrite: false, side: THREE.DoubleSide }), 0x5fa0ff, 0.6), false); dome.scale.y = 0.72; dome.visible = false; dome.renderOrder = 3;

  // A round stand for each line and network, with a ring in the colour of its state, a label that names it, and its link.
  type Set = { ring: THREE.MeshBasicMaterial; label: THREE.Sprite; tube: THREE.MeshStandardMaterial; line: THREE.CatmullRomCurve3; at: THREE.Vector3; shown: string };
  const sets = new Map<string, Set>(), base = new THREE.CylinderGeometry(0.62, 0.72, 0.22, 40), top = new THREE.CylinderGeometry(0.4, 0.46, 0.34, 40), circle = new THREE.TorusGeometry(0.6, 0.035, 10, 56), hits: THREE.Mesh[] = [];
  const add = (s: Stop, p: { x: number; z: number }) => {
    const at = new THREE.Vector3(p.x, 0, p.z), foot = own(base, dark), cap = own(top, metal); foot.position.set(p.x, 0.11, p.z); cap.position.set(p.x, 0.39, p.z);
    const ring = new THREE.MeshBasicMaterial(), r = own(circle, ring, false); r.rotation.x = Math.PI / 2; r.position.set(p.x, 0.24, p.z);
    const way = s.side === "in" ? -1 : 1, line = new THREE.CatmullRomCurve3([new THREE.Vector3(p.x - way * 0.6, 0.17, p.z), new THREE.Vector3(p.x - way * R * 0.26, 0.1, p.z * 0.92), new THREE.Vector3(way * 2.5, 0.12, p.z * 0.12), new THREE.Vector3(way * 1.5, 0.3, 0)]);
    const tube = new THREE.MeshStandardMaterial({ roughness: 0.4 }); own(new THREE.TubeGeometry(line, 64, 0.055, 10), tube);
    const label = stage.sign(new THREE.SpriteMaterial({ depthTest: false }), new THREE.Vector3(p.x, 0.68, p.z), wide, wide * (brief ? 0.1875 : 0.275)); label.center.x = 0.5 - way * (phone ? 0.06 : 0.22);
    const hit = new THREE.Mesh(new THREE.BoxGeometry(2.3, 1.5, 1.3), new THREE.MeshBasicMaterial({ visible: false })); hit.position.set(p.x, 0.75, p.z); hit.userData.id = s.id; hits.push(hit); scene.add(hit); sets.set(s.id, { ring, label, tube, line, at, shown: "" });
  };
  ins.forEach((s, i) => add(s, plan.left[i])); outs.forEach((s, i) => add(s, plan.right[i]));
  const mark = own(new THREE.TorusGeometry(0.82, 0.03, 10, 56), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.8, 2.2) }), false); mark.rotation.x = Math.PI / 2; mark.position.y = 0.05; mark.visible = false;

  const cone = beam(12, 5.6, 0xbfd4ff, 0.16); cone.position.set(0, 11, -0.5); scene.add(cone); const key = new THREE.SpotLight(0xdfe9ff, 900 * (R / 6.2) ** 2, 60, 0.95, 0.85, 2); key.position.set(-R * 0.3, 11 * (R / 6.2), R * 0.7); scene.add(key, key.target);
  let flow: { line: THREE.CatmullRomCurve3; i: number; n: number; out: boolean }[] = [], blocked: { line: THREE.CatmullRomCurve3; i: number; n: number }[] = [];
  const good = particles(220, 0x8fd0ff, (i, t, v) => { const f = flow[i]; if (!f) return 0; const k = (t * 0.2 + f.i / f.n) % 1; f.line.getPointAt(f.out ? 1 - k : k, v); v.y += 0.09; return 0.15 * Math.min(1, k * 12, (1 - k) * 12); });
  // Stopped at the edge of the dome, where they flare and go out.
  const harm = particles(60, 0xff5a44, (i, t, v) => { const f = blocked[i]; if (!f) return 0; const k = (t * 0.13 + f.i / f.n) % 1, end = 1 - 1.5 / f.line.getLength(); f.line.getPointAt(Math.min(k * 1.12, 1) * end, v); v.y += 0.1; return k > 0.89 ? 0.5 * (1 - k) / 0.11 : 0.2 * Math.min(1, k * 12); });
  good.points.renderOrder = harm.points.renderOrder = 4; scene.add(good.points, harm.points);
  const stop = stage.tick((time) => { const scale = host.clientHeight * stage.renderer.getPixelRatio() * 2; for (const p of [good, harm]) { (p.points.material as THREE.ShaderMaterial).uniforms.scale.value = scale; p.step(still ? 1 : time); } return !still && flow.length + blocked.length > 0; });

  let over: string | null = null; const point = (id: string | null, at = { x: 0, y: 0 }) => { if (id !== over) { over = id; const s = id ? sets.get(id) : null; mark.visible = !!s; if (s) mark.position.set(s.at.x, 0.05, s.at.z); stage.draw(); } on.over(id, at); };
  stage.hand((e) => (stage.pick(e, hits)?.object.userData.id as string | undefined) ?? null, point, on.open);
  const c = stage.controls, far = Math.max(R, plan.wide * 0.72) * 3.35 + 2.5; c.minPolarAngle = 0.35; c.maxPolarAngle = 1.4; c.minAzimuthAngle = -0.9; c.maxAzimuthAngle = 0.9;
  const steer = stage.steer(new THREE.Vector3(-far * 0.6, far * 0.95, far * 0.9), new THREE.Vector3(0, far * 0.62, far * 0.78), new THREE.Vector3(0, 0, R * 0.02));
  stage.hour(17.2, false); stage.sun.intensity = 1.3; stage.sun.position.set(8, 14, 10); scene.environmentIntensity = 0.85; scene.background = new THREE.Color(0x111a24); scene.fog = new THREE.Fog(0x111a24, far * 1.25, far * 2.8);
  stage.grade({ exposure: 1, lift: [0.004, 0.008, 0.018], gain: [0.97, 1, 1.06], saturation: 1.1, shafts: 0 });

  return {
    update(next: Stop[]) {
      const list = next.filter((s) => sets.has(s.id)), most = Math.max(1, ...list.map((s) => s.flow ?? 0));
      for (const s of list) { const v = sets.get(s.id)!, shown = [s.name, s.note, s.tone, s.dim].join("|"); if (shown === v.shown) continue; v.shown = shown;
        v.ring.color.set(s.tone ? GLOW[s.tone] : 0x5d9cff).multiplyScalar(s.dim ? 0.2 : 2.2); v.tube.color.set(s.flow === null ? 0x3b4550 : s.tone === "bad" ? 0x9c2d25 : 0x2c6bd6);
        v.label.material.map?.dispose(); v.label.material.map = name(s.name, s.side === "in" ? -1 : 1, brief ? undefined : s.note, s.tone); v.label.material.opacity = s.dim ? 0.35 : 1; v.label.material.needsUpdate = true;
        // A long side would be all labels: there, only what needs someone is named. Pointing at a stand names it.
        v.label.visible = (s.side === "in" ? ins : outs).length <= 12 || s.tone === "bad" || s.tone === "warn"; }
      flow = list.flatMap((s) => { const n = Math.min(dots(s.flow), Math.max(1, Math.round(4 + ((s.flow ?? 0) / most) * 10))); return Array.from({ length: n }, (_, i) => ({ line: sets.get(s.id)!.line, i, n, out: s.side === "out" })); }).slice(0, 220);
      blocked = list.flatMap((s) => { const n = Math.min(5, s.stopped ?? 0); return Array.from({ length: n }, (_, i) => ({ line: sets.get(s.id)!.line, i, n })); }).slice(0, 60); dome.visible = blocked.length > 0; stage.draw();
    },
    /** The one a keyboard is on. */
    point(id: string | null) { const s = id ? sets.get(id) : null; point(s ? id : null, s ? stage.spot(s.at) : undefined); },
    ...steer,
    end() { stop(); stage.end(); },
  };
}
