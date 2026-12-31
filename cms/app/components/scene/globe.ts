import * as THREE from "three";
import type { Tower } from "./city";
import { gather, landDots, onGlobe, sunSpot } from "./earth";
import { createStage } from "./stage";
import { GLOW, badge, plate } from "./textures";
import towns from "./towns.json";

/** A hotel on the globe. `live` is false when it has stopped reporting. */
export type Pin = Tower & { lat: number; lon: number; live: boolean };
const R = 5, WORST: Tower["tone"][] = ["bad", "off", "warn", "none", "ok"];

/** Every hotel where it really is, with the day and the night as they are now. */
export function globeScene(host: HTMLElement, places: { id: string; lat: number; lon: number }[], on: { over: (hotels: string | null, at: { x: number; y: number }) => void; open: (hotels: string) => void }, still: boolean) {
  const stage = createStage(host, { still, fov: 30, wide: 1.15, ground: 0, shadow: 6, corner: 0.4 }), { scene, sun } = stage, put = new THREE.Object3D(), pins = gather(places, 1.6);
  const at = (lat: number, lon: number, r: number) => { const p = onGlobe(lat, lon, r); return new THREE.Vector3(p.x, p.y, p.z); };
  /** Stands something on the ground, pointing away from the middle. */
  const stand = (o: THREE.Object3D, lat: number, lon: number, r: number) => { o.position.copy(at(lat, lon, r)); o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), o.position.clone().normalize()); };
  stage.hour(12, false); sun.castShadow = false; // Shadows on a ball this size are only noise.
  scene.background = new THREE.Color(0x05080f); scene.environmentIntensity = 0.22;

  const light = { value: new THREE.Vector3(0, 0, 1) };
  const sea = new THREE.Mesh(new THREE.SphereGeometry(R, 96, 64), new THREE.MeshStandardMaterial({ color: 0x123a60, roughness: 0.46, metalness: 0.2 })); scene.add(sea);
  const dots = landDots(stage.level() === 2 ? 26_000 : 15_000), land = new THREE.InstancedMesh(new THREE.CircleGeometry(stage.level() === 2 ? 0.036 : 0.047, 6), new THREE.MeshStandardMaterial({ color: 0xc8d6a4, roughness: 0.9, emissive: 0x33507a, emissiveIntensity: 0.55 }), dots.length);
  dots.forEach((d, i) => { stand(put, d.lat, d.lon, R + 0.012); put.updateMatrix(); land.setMatrixAt(i, put.matrix); }); scene.add(land);

  // Towns light up as the night reaches them.
  const lamps = new THREE.BufferGeometry(), where = new Float32Array((towns.length / 2) * 3); for (let i = 0; i < towns.length; i += 2) at(towns[i] / 10, towns[i + 1] / 10, R + 0.02).toArray(where, (i / 2) * 3);
  lamps.setAttribute("position", new THREE.BufferAttribute(where, 3));
  scene.add(new THREE.Points(lamps, new THREE.ShaderMaterial({ uniforms: { light, size: { value: 26 * stage.renderer.getPixelRatio() } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: "uniform vec3 light; uniform float size; varying float night; void main() { vec4 p = modelViewMatrix * vec4(position, 1.0); night = smoothstep(0.06, -0.16, dot(normalize(position), light)); gl_PointSize = size / -p.z; gl_Position = projectionMatrix * p; }",
    fragmentShader: "varying float night; void main() { float d = length(gl_PointCoord - 0.5) * 2.0; if (d > 1.0 || night < 0.01) discard; gl_FragColor = vec4(vec3(1.9, 1.05, 0.4) * exp(-d * d * 4.0) * night, 1.0); }" })));
  // Air: a thin blue edge, brighter where the sun is.
  const air = new THREE.Mesh(new THREE.SphereGeometry(R * 1.045, 96, 64), new THREE.ShaderMaterial({ uniforms: { light }, transparent: true, depthWrite: false, side: THREE.BackSide, blending: THREE.AdditiveBlending,
    vertexShader: "varying vec3 n, eye, w; void main() { vec4 p = modelViewMatrix * vec4(position, 1.0); n = normalMatrix * normal; w = normalize(position); eye = -p.xyz; gl_Position = projectionMatrix * p; }",
    fragmentShader: "uniform vec3 light; varying vec3 n, eye, w; void main() { float edge = pow(clamp(-dot(normalize(n), normalize(eye)) * 3.2, 0.0, 1.0), 2.0) , day = smoothstep(-0.35, 0.5, dot(w, light)); gl_FragColor = vec4(vec3(0.22, 0.5, 1.0) * edge * (0.12 + day * 0.9), 1.0); }" })); scene.add(air);
  const stars = new THREE.BufferGeometry(), far = new Float32Array(900 * 3); for (let i = 0; i < 900; i++) at(Math.asin(1 - (2 * (i + 0.5)) / 900) * 57.29578, i * 97.3 + ((i * 7919) % 131), 120).toArray(far, i * 3);
  stars.setAttribute("position", new THREE.BufferAttribute(far, 3)); scene.add(new THREE.Points(stars, new THREE.PointsMaterial({ color: 0x9fb2d0, size: 1.4 * stage.renderer.getPixelRatio(), sizeAttenuation: false, transparent: true, opacity: 0.6 })));

  // A column for each place, as tall as the hotels there are healthy, with a lit top.
  const shaft = new THREE.CylinderGeometry(0.035, 0.05, 1, 12); shaft.rotateX(Math.PI / 2); shaft.translate(0, 0, 0.5);
  const columns = new THREE.InstancedMesh(shaft, new THREE.MeshStandardMaterial({ color: 0xe9e2d3, roughness: 0.45, metalness: 0.3 }), pins.length), tops = new THREE.InstancedMesh(new THREE.SphereGeometry(0.085, 20, 14), new THREE.MeshBasicMaterial(), pins.length);
  // Easier to hit than what is drawn.
  const touch = new THREE.InstancedMesh(new THREE.SphereGeometry(0.24, 8, 6), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }), pins.length); scene.add(columns, tops, touch);
  const names = new THREE.Group(), waves: { mesh: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>; i: number }[] = []; scene.add(names);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.014, 8, 40), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 2.6, 3.4) })); ring.visible = false; scene.add(ring);
  let over = -1, list = new Map<string, Pin>();
  const tall = (i: number) => { const known = pins[i].hotels.flatMap((h) => list.get(h)?.score ?? []); return known.length ? 0.22 + (Math.min(...known) / 100) * 0.55 : 0.16; };
  const near = (p: THREE.Vector3) => p.dot(stage.camera.position) > R * R * 0.98; // On the side that faces us.
  const point = (i: number, where = { x: 0, y: 0 }) => { if (i !== over) { over = i; ring.visible = i >= 0; if (i >= 0) stand(ring, pins[i].lat, pins[i].lon, R + 0.03); stage.draw(); } on.over(i < 0 ? null : pins[i].hotels.join(), where); };
  stage.hand((e) => { const h = stage.pick(e, [touch, sea]); return h?.object === touch ? h.instanceId! : null; }, (i, w) => point(i ?? -1, w), (i) => on.open(pins[i].hotels.join()));

  const c = stage.controls; c.minPolarAngle = 0.35; c.maxPolarAngle = Math.PI - 0.35; c.rotateSpeed = 0.5;
  // Opens where most hotels are: the middle of the ones that can be seen together.
  const spots = pins.map((p) => at(p.lat, p.lon, 1)), seen = (from: THREE.Vector3) => pins.reduce((n, p, i) => n + (spots[i].dot(from) > 0.72 ? p.hotels.length : 0), 0), best = spots.reduce((a, b) => (seen(b) > seen(a) ? b : a), spots[0] ?? new THREE.Vector3(0.4, 0.2, 1));
  const mid = spots.reduce((v, s) => (s.dot(best) > 0.72 ? v.add(s) : v), new THREE.Vector3()); if (!mid.length()) mid.copy(best); mid.setY(Math.max(-0.7 * mid.length(), Math.min(0.7 * mid.length(), mid.y)));
  const home = mid.normalize().multiplyScalar(22), steer = stage.steer(home.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -0.9).multiplyScalar(1.25), home, new THREE.Vector3());
  const stop = stage.tick((time) => {
    for (const s of names.children) s.visible = near(s.position);
    for (const { mesh, i } of waves) { const t = (time * 0.35 + i * 0.37) % 1; mesh.scale.setScalar(still ? 1 : 0.4 + t * 1.6); mesh.material.opacity = still ? 0.4 : (1 - t) * 0.55; }
    return waves.length > 0;
  });
  stage.grade({ exposure: 1.02, lift: [0.004, 0.006, 0.014], gain: [1.02, 1, 0.98], saturation: 1.1, shafts: 0.05 });
  return {
    /** Moves the sun to where it is at this moment. */
    time(now: number) { const s = sunSpot(now), p = at(s.lat, s.lon, 1); light.value.copy(p); sun.position.copy(p).multiplyScalar(40); sun.intensity = 3.4; sun.color.set(0xfff4e2); stage.draw(); },
    update(next: Pin[]) {
      list = new Map(next.map((p) => [p.id, p])); const tint = new THREE.Color(), few = pins.length <= (host.clientWidth < 500 ? 5 : 14);
      for (const s of [...names.children] as THREE.Sprite[]) { s.material.map?.dispose(); s.material.dispose(); } names.clear(); for (const w of waves) { scene.remove(w.mesh); w.mesh.geometry.dispose(); w.mesh.material.dispose(); } waves.length = 0;
      pins.forEach((p, i) => {
        const own = p.hotels.flatMap((h) => list.get(h) ?? []), shown = own.filter((h) => !h.dim), tone = WORST.find((t) => shown.some((h) => h.tone === t)) ?? "none", look = tone === "off" ? "bad" : tone, h = tall(i), top = at(p.lat, p.lon, R + h);
        stand(put, p.lat, p.lon, R); put.scale.set(1, 1, h); put.updateMatrix(); columns.setMatrixAt(i, put.matrix); put.scale.setScalar(1); put.position.copy(top); put.updateMatrix(); tops.setMatrixAt(i, put.matrix); touch.setMatrixAt(i, put.matrix);
        tops.setColorAt(i, tint.setHex(GLOW[look]).multiplyScalar(shown.length ? 2 : 0.15));
        if (few && shown.length) names.add(stage.sign(new THREE.SpriteMaterial({ depthTest: false, map: plate(own.length > 1 ? `${own[0].name} and ${own.length - 1} more` : own[0].name, 0, undefined, look) }), top.clone().multiplyScalar(1.02), 170, 32));
        else if (shown.length && look !== "ok") names.add(stage.sign(new THREE.SpriteMaterial({ depthTest: false, map: badge(look) }), top.clone().multiplyScalar(1.015), 18, 18));
        if (shown.some((s) => s.live)) { const mesh = new THREE.Mesh(new THREE.RingGeometry(0.17, 0.19, 40), new THREE.MeshBasicMaterial({ color: 0x9fd0ff, transparent: true, depthWrite: false, side: THREE.DoubleSide })); stand(mesh, p.lat, p.lon, R + 0.025); scene.add(mesh); waves.push({ mesh, i }); }
      });
      for (const m of [columns, tops, touch]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); } tops.instanceColor!.needsUpdate = true; stage.draw();
    },
    point(id: string | null) { const i = pins.findIndex((p) => id !== null && p.hotels.includes(id)); if (i >= 0) { const to = at(pins[i].lat, pins[i].lon, 22); stage.look(stage.camera.position.clone(), to, new THREE.Vector3()); } point(i, i < 0 ? undefined : { x: host.clientWidth / 2, y: host.clientHeight / 2 }); },
    ...steer,
    end() { stop(); stage.end(); },
  };
}
