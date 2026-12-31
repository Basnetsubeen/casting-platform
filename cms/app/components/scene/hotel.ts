import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { CELL, hotelPlan, type Spot } from "./places";
import { createStage, particles, translucent } from "./stage";
import { drawn, slabs } from "./textures";

export type Room = { room: string; state: "cast" | "ok" | "warn" | "bad" | "none"; text: string; dim?: boolean };
/** Brighter than white where a room is casting, so the glass glows. */
const LIGHT: Record<Room["state"], [number, number, number]> = { cast: [3.6, 2.1, 0.75], ok: [0.2, 0.31, 0.56], warn: [2.5, 1.15, 0.18], bad: [2.7, 0.2, 0.14], none: [0.05, 0.065, 0.1] };

/** The hotel, with a window for every room. Lit windows are casting. Dots run from the roof to them. */
export function hotelScene(host: HTMLElement, floors: { rooms: string[] }[], on: { over: (room: string | null, at: { x: number; y: number }) => void; open: (room: string) => void }, still: boolean) {
  const plan = hotelPlan(floors), { width: W, depth: D, height: H } = plan, reach = Math.max(W, H, D);
  const stage = createStage(host, { still, fov: 32, wide: 1.5, ground: reach * 7, shadow: reach * 1.5, corner: 0.8 }), { scene } = stage, plain = new THREE.Object3D();
  const own = (g: THREE.BufferGeometry, m: THREE.Material, cast = true) => { const o = new THREE.Mesh(g, m); o.castShadow = cast; o.receiveShadow = true; scene.add(o); return o; };
  const tiled = (s: ReturnType<typeof slabs>, x: number, y: number) => { for (const t of Object.values(s)) t.repeat.set(x, y); return s; };

  // Walls, floor plates and the ground.
  const stone = (x: number, y: number) => new THREE.MeshStandardMaterial({ color: 0xc9bda8, metalness: 0, ...tiled(slabs(4, 6), x, y), normalScale: new THREE.Vector2(0.9, 0.9) });
  const wall = [stone(D / 4, H / 4), stone(D / 4, H / 4), stone(W / 4, D / 4), stone(W / 4, D / 4), stone(W / 4, H / 4), stone(W / 4, H / 4)];
  const body = new THREE.Mesh(new THREE.BoxGeometry(W, H - 0.02, D), wall); body.position.y = H / 2; body.castShadow = body.receiveShadow = true; scene.add(body);
  const trim = new THREE.MeshStandardMaterial({ color: 0xe9e2d3, roughness: 0.62 }), dark = new THREE.MeshStandardMaterial({ color: 0x1c2630, metalness: 0.75, roughness: 0.34 });
  const plates = Array.from({ length: plan.floors + 1 }, (_, i) => { const g = new THREE.BoxGeometry(W + 0.24, 0.09, D + 0.24); g.translate(0, 1.5 + i * CELL.h, 0); return g; }), edge = new THREE.BoxGeometry(W + 0.4, 0.42, D + 0.4); edge.translate(0, H, 0);
  own(mergeGeometries([...plates, edge])!, trim);
  const ground = own(new THREE.PlaneGeometry(reach * 14, reach * 14), new THREE.MeshStandardMaterial({ color: 0x6f7378, ...tiled(slabs(5, 5, 0.8), reach * 1.7, reach * 1.7), normalScale: new THREE.Vector2(0.55, 0.55) }), false); ground.rotation.x = -Math.PI / 2;
  // The glass front of the lobby, its canopy, and what stands on the roof.
  const lobby = own(new THREE.BoxGeometry(W * 0.82, 1.02, 0.06), new THREE.MeshStandardMaterial({ color: 0x10202a, metalness: 0.9, roughness: 0.08, emissive: 0xffb867, emissiveIntensity: 0.9 }), false); lobby.position.set(0, 0.66, D / 2 + 0.02);
  const bars = Array.from({ length: Math.max(3, Math.round(W / 0.8)) }, (_, i) => { const g = new THREE.BoxGeometry(0.045, 1.06, 0.1); g.translate(-W * 0.41 + (i * W * 0.82) / (Math.max(3, Math.round(W / 0.8)) - 1), 0.66, D / 2 + 0.05); return g; }), roof = new THREE.BoxGeometry(2.5, 0.09, 1.5); roof.translate(0, 1.32, D / 2 + 0.75);
  const posts = [-1.1, 1.1].map((x) => { const g = new THREE.CylinderGeometry(0.035, 0.035, 1.3, 10).toNonIndexed(); g.translate(x, 0.65, D / 2 + 1.38); return g; });
  const units = [[-W * 0.28, 0.55, 1.1, 0.8], [W * 0.05, 0.4, 0.9, 0.9], [-W * 0.02, 0.3, 0.5, 0.5]].map(([x, h, w, d]) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, H + 0.21 + h / 2, -D * 0.14); return g; });
  const top = new THREE.Vector3(W * 0.33, H + 2.15, 0), mast = new THREE.CylinderGeometry(0.022, 0.05, 2, 8); mast.translate(top.x, H + 1.2, 0);
  own(mergeGeometries([...bars, roof, ...posts, ...units, mast].map((g) => (g.index ? g.toNonIndexed() : g)))!, dark);
  const lamp = new THREE.PointLight(0xffc27a, 9, 9, 2); lamp.position.set(0, 1.1, D / 2 + 1); scene.add(lamp);
  const red = own(new THREE.SphereGeometry(0.06, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 0.4, 0.3) }), false); red.position.copy(top);

  // Neighbours, far enough away to be only shapes.
  const block = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x76838f, roughness: 0.85 }), 34);
  for (let i = 0; i < 34; i++) { const a = -2.75 + (i / 33) * 2.4 + Math.sin(i * 7.7) * 0.05, r = reach * (2.6 + ((i * 37) % 10) / 6), h = reach * (0.22 + ((i * 53) % 17) / 22); plain.position.set(Math.cos(a) * r, h / 2, Math.sin(a) * r); plain.scale.set(reach * (0.16 + (i % 5) * 0.05), h, reach * 0.2); plain.rotation.set(0, -a, 0); plain.updateMatrix(); block.setMatrixAt(i, plain.matrix); }
  scene.add(block); plain.rotation.set(0, 0, 0);

  // Trees: thin leaves that let the sun through.
  const leaf = translucent(new THREE.MeshStandardMaterial({ color: 0x4f7a3a, roughness: 0.75, flatShading: true }), 0x7fb23a, 0.42), crowns: THREE.BufferGeometry[] = [], trunks: THREE.BufferGeometry[] = [];
  const trees = [[-W / 2 - 1.4, D / 2 + 1.3], [-W / 2 - 0.4, D / 2 + 2.7], [W / 2 + 1.7, D / 2 + 1.7], [W / 2 + 2.1, -0.5], [W / 2 + 1.8, -D / 2 - 0.4], [-W / 2 - 1.7, -0.6]];
  trees.forEach(([x, z], t) => { const s = 0.85 + (t % 3) * 0.16; for (let i = 0; i < 7; i++) { const g = new THREE.IcosahedronGeometry(0.42 * s, 1), p = g.attributes.position; for (let k = 0; k < p.count; k++) { const n = 1 + 0.22 * Math.sin(p.getX(k) * 19 + p.getY(k) * 23 + p.getZ(k) * 17 + i); p.setXYZ(k, p.getX(k) * n, p.getY(k) * n, p.getZ(k) * n); } g.computeVertexNormals(); g.translate(x + Math.cos(i * 2.4) * 0.36 * s, (1.35 + (i % 4) * 0.27) * s, z + Math.sin(i * 2.4) * 0.36 * s); crowns.push(g); }
    const g = new THREE.CylinderGeometry(0.045, 0.075, 1.3 * s, 7); g.translate(x, 0.65 * s, z); trunks.push(g); });
  own(mergeGeometries(crowns)!, leaf); own(mergeGeometries(trunks)!, new THREE.MeshStandardMaterial({ color: 0x4b3a2c, roughness: 0.95 }));

  // One window for each room.
  const n = plan.spots.length, inside = drawn(64, 64, (c) => { const g = c.createLinearGradient(0, 0, 0, 64); g.addColorStop(0, "#fff"); g.addColorStop(1, "#8d8d8d"); c.fillStyle = g; c.fillRect(0, 0, 64, 64); c.fillStyle = "rgba(0,0,0,.42)"; for (const x of [0, 4, 8, 52, 56, 60]) c.fillRect(x, 0, 3, 64); c.fillStyle = "rgba(0,0,0,.5)"; c.fillRect(31, 0, 2, 64); });
  const pane = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.86, 0.74), new THREE.MeshBasicMaterial({ map: inside }), n), glass = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.86, 0.74), new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.05, transparent: true, opacity: 0.16, depthWrite: false }), n);
  const rim = mergeGeometries([[0, 0.4, 0.98, 0.06], [0, -0.4, 1.02, 0.09], [-0.46, 0, 0.06, 0.8], [0.46, 0, 0.06, 0.8]].map(([x, y, w, h]) => { const g = new THREE.BoxGeometry(w, h, 0.13); g.translate(x, y, 0.03); return g; }))!, frames = new THREE.InstancedMesh(rim, trim, n); frames.castShadow = frames.receiveShadow = true;
  const put = (m: THREE.InstancedMesh, i: number, s: Spot, out: number) => { plain.position.set(s.x + (s.side ? out : 0), s.y, s.z + (s.side ? 0 : out)); plain.rotation.set(0, s.side ? Math.PI / 2 : 0, 0); plain.scale.setScalar(1); plain.updateMatrix(); m.setMatrixAt(i, plain.matrix); };
  plan.spots.forEach((s, i) => { put(pane, i, s, 0.012); put(glass, i, s, 0.03); put(frames, i, s, 0.02); }); scene.add(pane, glass, frames);
  const ring = new THREE.Mesh(mergeGeometries([[0, 0.47, 1.06, 0.05], [0, -0.47, 1.06, 0.05], [-0.53, 0, 0.05, 0.98], [0.53, 0, 0.05, 0.98]].map(([x, y, w, h]) => { const g = new THREE.BoxGeometry(w, h, 0.05); g.translate(x, y, 0); return g; }))!, new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 2.8, 3.4) })); ring.visible = false; scene.add(ring);

  // A problem has a shape as well as a colour.
  const sign = (word: string, back: string, ink: string) => new THREE.SpriteMaterial({ map: drawn(96, 96, (c) => { c.fillStyle = back; c.strokeStyle = "#fff"; c.lineWidth = 7; c.beginPath(); c.arc(48, 48, 42, 0, 7); c.fill(); c.stroke(); c.fillStyle = ink; c.font = "bold 62px system-ui, sans-serif"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(word, 48, 51); }), depthTest: false });
  const signs = { bad: sign("×", "#c2261d", "#fff"), warn: sign("!", "#ffb02e", "#2b1a00") }, pins = new THREE.Group(); pins.renderOrder = 5; scene.add(pins);

  let casting: Spot[] = [], rooms = new Map<string, Room>(), over = -1;
  const DOTS = 160, from = top.clone(), to = new THREE.Vector3(), bend = new THREE.Vector3();
  const stream = particles(DOTS, 0xffcf7a, (i, time, at) => {
    if (!casting.length) return 0; const s = casting[i % casting.length], t = (time * 0.22 + i * 0.6180339) % 1, out = s.side ? 0 : 1;
    to.set(s.x + (s.side ? 0.12 : 0), s.y, s.z + (s.side ? 0 : 0.12)); bend.set(s.side ? W / 2 + 2.2 : (from.x + s.x) / 2, H + 1.1, out ? D / 2 + 2.2 : (from.z + s.z) / 2);
    const a = (1 - t) ** 2, b = 2 * t * (1 - t), c = t * t; at.set(a * from.x + b * bend.x + c * to.x, a * from.y + b * bend.y + c * to.y, a * from.z + b * bend.z + c * to.z);
    return i < casting.length * 9 ? 0.13 * Math.min(1, t * 8, (1 - t) * 8) : 0;
  }); scene.add(stream.points); stream.points.renderOrder = 4;

  const stop = stage.tick((time) => { if (!casting.length) return false; stream.step(still ? 1 : time); (stream.points.material as THREE.ShaderMaterial).uniforms.scale.value = host.clientHeight * stage.renderer.getPixelRatio() * 1.6; return true; });
  const canvas = stage.renderer.domElement; let press = { x: 0, y: 0 };
  const point = (i: number, at = { x: 0, y: 0 }) => {
    if (i !== over) { over = i; ring.visible = i >= 0; canvas.style.cursor = i >= 0 ? "pointer" : "grab"; if (i >= 0) { const s = plan.spots[i]; ring.position.set(s.x + (s.side ? 0.1 : 0), s.y, s.z + (s.side ? 0 : 0.1)); ring.rotation.y = s.side ? Math.PI / 2 : 0; } stage.draw(); }
    on.over(i < 0 ? null : plan.spots[i].room, at);
  };
  // The wall is tested too, so a window can't be picked through the building.
  const hit = (e: PointerEvent) => { const h = stage.pick(e, [pane, body]); return h?.object === pane ? h.instanceId! : -1; };
  canvas.addEventListener("pointermove", (e) => { const b = host.getBoundingClientRect(); if (!e.buttons) point(hit(e), { x: e.clientX - b.left, y: e.clientY - b.top }); }); canvas.addEventListener("pointerleave", () => point(-1));
  canvas.addEventListener("pointerdown", (e) => { press = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener("pointerup", (e) => { if (e.button === 0 && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 6) { const i = hit(e); if (i >= 0) on.open(plan.spots[i].room); } });

  const c = stage.controls, far = Math.max(H * 1.55, (W + D * 0.6) * 1.08) + 3, aim = new THREE.Vector3(0, H * 0.45, 0), home = new THREE.Vector3(far * 0.47, H * 0.42 + 1.2, far * 0.9);
  c.minPolarAngle = 0.75; c.maxPolarAngle = 1.53; c.minAzimuthAngle = -0.5; c.maxAzimuthAngle = 1.35; stage.look(home.clone().multiplyScalar(1.35).setY(H * 1.3 + 3), home, aim); scene.fog = new THREE.Fog(0x8aa0b4, far * 1.6, far * 7);

  return {
    hour(hour: number) {
      const { night, low } = stage.hour(hour), dusk = night ? 0 : low; (scene.fog as THREE.Fog).color.set(night ? 0x0c1220 : new THREE.Color(0.36 + dusk * 0.4, 0.46 - dusk * 0.02, 0.62 - dusk * 0.26));
      lamp.intensity = night ? 16 : 3 + dusk * 9; (lobby.material as THREE.MeshStandardMaterial).emissiveIntensity = night ? 1.5 : 0.25 + dusk;
      stage.grade({ exposure: night ? 1.25 : 0.78 + dusk * 0.12, lift: night ? [0.004, 0.008, 0.024] : [0.006, 0.006, 0.014], gain: night ? [0.95, 1, 1.09] : [1.04 + dusk * 0.03, 1, 0.95], saturation: 1.08, shafts: night ? 0.04 : 0.2 + dusk * 0.22 });
    },
    rooms(list: Room[]) {
      rooms = new Map(list.map((r) => [r.room, r])); casting = plan.spots.filter((s) => { const r = rooms.get(s.room); return r?.state === "cast" && !r.dim; }); for (const p of [...pins.children]) pins.remove(p);
      const tone = new THREE.Color(); plan.spots.forEach((s, i) => { const r = rooms.get(s.room), state = r?.state ?? "none"; pane.setColorAt(i, tone.setRGB(...LIGHT[state]).multiplyScalar(!r || r.dim ? 0.09 : 1));
        if (r && !r.dim && (state === "bad" || state === "warn") && pins.children.length < 60) { const p = new THREE.Sprite(signs[state]); p.position.set(s.x + (s.side ? 0.35 : 0.3), s.y + 0.27, s.z + (s.side ? -0.3 : 0.35)); p.scale.setScalar(0.42); pins.add(p); } });
      pane.instanceColor!.needsUpdate = true; stream.points.visible = casting.length > 0; stage.draw();
    },
    /** The room a keyboard is on. */
    point(room: string | null) { const i = plan.spots.findIndex((s) => s.room === room); point(i, i < 0 ? undefined : stage.spot(new THREE.Vector3(plan.spots[i].x, plan.spots[i].y, plan.spots[i].z))); },
    turn(by: number) { const o = stage.camera.position.clone().sub(aim).applyAxisAngle(new THREE.Vector3(0, 1, 0), by).add(aim); stage.look(stage.camera.position.clone(), o, aim); },
    zoom(by: number) { const o = stage.camera.position.clone().sub(aim).multiplyScalar(by); o.setLength(Math.min(far * 1.7, Math.max(far * 0.4, o.length()))); stage.look(stage.camera.position.clone(), o.add(aim), aim); },
    home() { stage.look(stage.camera.position.clone(), home, aim); },
    end() { stop(); stage.end(); },
  };
}
