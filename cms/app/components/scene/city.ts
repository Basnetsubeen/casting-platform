import * as THREE from "three";
import { cityPlan } from "./places";
import { createStage, translucent } from "./stage";
import { drawn, slabs } from "./textures";

export type Tower = { id: string; name: string; text: string; tone: "ok" | "warn" | "bad" | "off" | "none"; /** Health out of 100, or null when it isn't known. */ score: number | null; dim?: boolean };
const LIGHT: Record<Tower["tone"], [number, number, number]> = { ok: [0.35, 1.5, 0.75], warn: [2.8, 1.3, 0.2], bad: [3, 0.25, 0.16], off: [0.7, 0.16, 0.14], none: [0.2, 0.24, 0.3] };
const SIGN: Partial<Record<Tower["tone"], [string, string, string]>> = { warn: ["!", "#ffb02e", "#2b1a00"], bad: ["×", "#c2261d", "#fff"], off: ["×", "#5b2320", "#fff"], none: ["?", "#5b6876", "#fff"] };
/** Taller is healthier. A hotel without a reading stays low, so it never looks fine. */
const tall = (t?: Tower) => (t?.score == null ? 0.7 : 1 + (t.score / 100) * 3);

/** Every hotel as a tower, in a block for each region. */
export function cityScene(host: HTMLElement, regions: { name: string; hotels: string[] }[], on: { over: (id: string | null, at: { x: number; y: number }) => void; open: (id: string) => void }, still: boolean) {
  const plan = cityPlan(regions), { plots } = plan, reach = Math.max(9, plan.width * 0.62, plan.depth), n = plots.length;
  const stage = createStage(host, { still, fov: 28, wide: 1.6, ground: reach * 6, shadow: reach * 1.2, corner: 0.7 }), { scene } = stage, put = new THREE.Object3D();
  const tiled = (s: ReturnType<typeof slabs>, x: number) => { for (const t of Object.values(s)) t.repeat.set(x, x); return s; };
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(reach * 14, reach * 14), new THREE.MeshStandardMaterial({ color: 0x565d66, ...tiled(slabs(5, 5, 0.8), reach * 1.6), normalScale: new THREE.Vector2(0.4, 0.4) })); ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
  const leaf = translucent(new THREE.MeshStandardMaterial({ color: 0x4f7a3a, roughness: 0.75, flatShading: true }), 0x7fb23a, 0.42), kerb = new THREE.MeshStandardMaterial({ color: 0xb9b3a6, ...tiled(slabs(6, 6), 3) }), trees: [number, number][] = [];
  plan.areas.forEach((a, i) => {
    const base = new THREE.Mesh(new THREE.BoxGeometry(a.w + 0.7, 0.12, a.d + 0.7), kerb); base.position.set(a.x, 0.06, a.z); base.receiveShadow = base.castShadow = true; scene.add(base);
    const wide = Math.max(3.2, Math.min(a.w + 0.7, Math.max(6, reach * 0.3))), sign = new THREE.Mesh(new THREE.PlaneGeometry(wide, wide / 8), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, map: drawn(960, 120, (c) => { c.fillStyle = "#0c131bdd"; c.beginPath(); c.roundRect(4, 4, 952, 112, 24); c.fill(); c.fillStyle = "#fff"; c.font = "650 62px system-ui, sans-serif"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(regions[i].name || "No region", 480, 62, 900); }) }));
    sign.rotation.x = -Math.PI / 2; sign.position.set(a.x, 0.03, a.z + a.d / 2 + 0.35 + wide / 16 + 0.08); sign.renderOrder = 2; scene.add(sign); for (const x of [-1, 1]) trees.push([a.x + x * (a.w / 2 + 0.66), a.z - a.d / 2]);
  });
  const crown = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.3, 1), leaf, trees.length); trees.forEach(([x, z], i) => { put.position.set(x, 0.55, z); put.scale.set(1, 1.35, 1); put.rotation.set(0, i, 0); put.updateMatrix(); crown.setMatrixAt(i, put.matrix); }); crown.castShadow = true; scene.add(crown); put.rotation.set(0, 0, 0);

  // Towers share one shape. The glass is lit from inside, floor by floor.
  const glass = drawn(128, 256, (c) => { c.fillStyle = "#000"; c.fillRect(0, 0, 128, 256); for (let y = 0; y < 16; y++) for (let x = 0; x < 6; x++) { const v = Math.abs(Math.sin(x * 91.7 + y * 47.3) * 43758.5) % 1; c.fillStyle = v > 0.62 ? "#ffd79a" : v > 0.3 ? "#2e4a72" : "#152236"; c.fillRect(8 + x * 19, 7 + y * 15.5, 13, 9); } });
  const wall = new THREE.MeshStandardMaterial({ color: 0xd9d2c4, roughness: 0.6, metalness: 0.1, emissiveMap: glass, emissive: 0xffffff, emissiveIntensity: 0.7 }), plain = new THREE.MeshStandardMaterial({ color: 0xb9b1a2, roughness: 0.8 });
  const shape = new THREE.BoxGeometry(1.05, 1, 1.05); shape.translate(0, 0.5, 0); const cap = new THREE.BoxGeometry(1.13, 0.1, 1.13);
  const towers = new THREE.InstancedMesh(shape, [wall, wall, plain, plain, wall, wall], n), roofs = new THREE.InstancedMesh(cap, new THREE.MeshBasicMaterial(), n); towers.castShadow = towers.receiveShadow = roofs.castShadow = true; scene.add(towers, roofs);
  const signs = new Map(Object.entries(SIGN).map(([k, [word, back, ink]]) => [k, new THREE.SpriteMaterial({ depthTest: false, map: drawn(96, 96, (c) => { c.fillStyle = back; c.strokeStyle = "#fff"; c.lineWidth = 7; c.beginPath(); c.arc(48, 48, 42, 0, 7); c.fill(); c.stroke(); c.fillStyle = ink; c.font = "bold 62px system-ui, sans-serif"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(word, 48, 51); }) })])), pins = new THREE.Group(), names = new THREE.Group(); scene.add(pins, names);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.04, 8, 48), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 2.6, 3.4) })); ring.rotation.x = Math.PI / 2; ring.visible = false; scene.add(ring);
  let list = new Map<string, Tower>(), over = -1;
  const point = (i: number, at = { x: 0, y: 0 }) => { if (i !== over) { over = i; ring.visible = i >= 0; if (i >= 0) ring.position.set(plots[i].x, 0.16, plots[i].z); stage.draw(); } on.over(i < 0 ? null : plots[i].hotel, at); };
  stage.hand((e) => stage.pick(e, [towers])?.instanceId ?? null, (i, at) => point(i ?? -1, at), (i) => on.open(plots[i].hotel));
  const c = stage.controls, far = Math.max(plan.width * 1.3, plan.depth * 1.75) + 12; c.minPolarAngle = 0.4; c.maxPolarAngle = 1.42;
  const home = new THREE.Vector3(far * 0.32, far * 0.58, far * 0.75), aim = new THREE.Vector3(0, 0.8, 0), steer = stage.steer(home.clone().multiplyScalar(1.4), home, aim); scene.fog = new THREE.Fog(0x8aa0b4, far * 1.5, far * 6);
  return {
    hour(hour: number) {
      const { night, low } = stage.hour(hour), dusk = night ? 0 : low; (scene.fog as THREE.Fog).color.set(night ? 0x0c1220 : new THREE.Color(0.36 + dusk * 0.4, 0.46 - dusk * 0.02, 0.62 - dusk * 0.26)); wall.emissiveIntensity = night ? 1.6 : 0.35 + dusk * 0.8;
      stage.grade({ exposure: night ? 1.3 : 0.8 + dusk * 0.12, lift: night ? [0.004, 0.008, 0.024] : [0.006, 0.006, 0.014], gain: night ? [0.95, 1, 1.09] : [1.03, 1, 0.96], saturation: 1.08, shafts: night ? 0.04 : 0.16 + dusk * 0.2 });
    },
    update(next: Tower[]) {
      list = new Map(next.map((t) => [t.id, t])); const tint = new THREE.Color(); for (const p of [...pins.children]) pins.remove(p); for (const s of [...names.children] as THREE.Sprite[]) { s.material.map?.dispose(); s.material.dispose(); names.remove(s); }
      // Too many signs hide the city, so the worst come first.
      const RANK = ["bad", "off", "warn", "none"], signed = new Set(next.filter((t) => t.tone !== "ok" && !t.dim).sort((a, b) => RANK.indexOf(a.tone) - RANK.indexOf(b.tone)).slice(0, 90).map((t) => t.id));
      plots.forEach((p, i) => { const t = list.get(p.hotel), h = tall(t), tone = t?.tone ?? "none";
        put.position.set(p.x, 0.12, p.z); put.scale.set(1, h, 1); put.updateMatrix(); towers.setMatrixAt(i, put.matrix); towers.setColorAt(i, tint.setScalar(t?.dim ? 0.25 : 1)); put.position.y = h + 0.16; put.scale.set(1, 1, 1); put.updateMatrix(); roofs.setMatrixAt(i, put.matrix); roofs.setColorAt(i, tint.setRGB(...LIGHT[tone]).multiplyScalar(t?.dim ? 0.12 : 1));
        const sign = signs.get(tone); if (sign && !t?.dim && signed.has(p.hotel)) { pins.add(stage.sign(sign, new THREE.Vector3(p.x, h + 0.25, p.z), 20, 20)); }
        if (t && n <= (host.clientWidth < 500 ? 6 : 16) && !t.dim) { names.add(stage.sign(new THREE.SpriteMaterial({ depthTest: false, map: drawn(480, 84, (c) => { c.font = "600 44px system-ui, sans-serif"; const w = Math.min(474, c.measureText(t.name).width + 40); c.fillStyle = "#0c131bdd"; c.beginPath(); c.roundRect(240 - w / 2, 3, w, 78, 20); c.fill(); c.fillStyle = "#fff"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(t.name, 240, 44, 440); }) }), new THREE.Vector3(p.x, h + (sign ? 0.95 : 0.3), p.z), 144, 25.2)); } });
      for (const m of [towers, roofs]) { m.instanceMatrix.needsUpdate = true; m.instanceColor!.needsUpdate = true; m.computeBoundingSphere(); } stage.draw();
    },
    point(id: string | null) { const i = plots.findIndex((p) => p.hotel === id); point(i, i < 0 ? undefined : stage.spot(new THREE.Vector3(plots[i].x, 1, plots[i].z))); },
    ...steer,
    end() { stage.end(); },
  };
}
