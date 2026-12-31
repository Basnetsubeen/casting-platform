import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { dots } from "./places";
import { beam, createStage, particles, translucent } from "./stage";
import { brushed, drawn, slabs } from "./textures";

export type Jack = { id: string; /** What is printed over it. */ name: string; state: "ok" | "attention" | "lost" | "off"; usb?: boolean; mbpsIn?: number | null; mbpsOut?: number | null };
export type Lamp = { colour: string; signal: string };
const LED = { ok: 0x35e07a, attention: 0xffa51f, lost: 0xff3b2e, off: 0x10161b } as const, LAMP: Record<string, number> = { green: 0x2ee27a, white: 0xffffff, blue: 0x3b82ff, amber: 0xff9d1c, red: 0xff3226, purple: 0xd33bff, off: 0x222a30 };
/** The same blinking as on the case: steady, slow, fast, or a number of short breaks. */
const shines = (signal: string, time: number) => { const s = signal.split(" ")[0].toLowerCase(); if (s === "slow") return time % 2 < 1; if (s === "fast") return time % 0.4 < 0.2; const n = Number(s); if (!(n > 0)) return true; const t = time % (1.6 + n * 0.4); return !(t < n * 0.4 && t % 0.4 > 0.2); };

/** The device on a bench, with its real ports. Dots on a cable are measured traffic. */
export function deviceScene(host: HTMLElement, jacks: Jack[], on: { over: (id: string | null, at: { x: number; y: number }) => void; pick: (id: string) => void }, still: boolean) {
  const sockets = jacks.filter((j) => !j.usb), usb = jacks.find((j) => j.usb), gap = 1.28, W = Math.max(6.4, sockets.length * gap + 3.9), H = 1.5, D = 3.6, left = -W / 2 + 0.95, y0 = 0.16;
  const stage = createStage(host, { still, fov: 26, wide: 2.1, ground: 34, shadow: 8, corner: 0.34 }), { scene } = stage;
  const own = (g: THREE.BufferGeometry, m: THREE.Material, shadow = true) => { const o = new THREE.Mesh(g, m); o.castShadow = shadow; o.receiveShadow = true; scene.add(o); return o; };
  const tiled = (s: ReturnType<typeof slabs>, x: number, y: number) => { for (const t of Object.values(s)) t.repeat.set(x, y); return s; };
  const metal = new THREE.MeshStandardMaterial({ color: 0x7d8c9a, metalness: 0.78, ...tiled(brushed(), 0.32, 0.32), normalScale: new THREE.Vector2(0.45, 0.45) }), black = new THREE.MeshStandardMaterial({ color: 0x07090b, roughness: 0.6 }), gold = new THREE.MeshStandardMaterial({ color: 0xe0b45a, metalness: 1, roughness: 0.28 }), steel = new THREE.MeshStandardMaterial({ color: 0xaab4bd, metalness: 1, roughness: 0.3 });

  // The front plate is one sheet with real holes, so light and shadow fall into them.
  const plate = new THREE.Shape(), r = 0.13, x1 = W / 2, y1 = H; plate.moveTo(-x1 + r, 0); plate.lineTo(x1 - r, 0); plate.quadraticCurveTo(x1, 0, x1, r); plate.lineTo(x1, y1 - r); plate.quadraticCurveTo(x1, y1, x1 - r, y1); plate.lineTo(-x1 + r, y1); plate.quadraticCurveTo(-x1, y1, -x1, y1 - r); plate.lineTo(-x1, r); plate.quadraticCurveTo(-x1, 0, -x1 + r, 0);
  const cut = (x: number, y: number, w: number, h: number) => { const p = new THREE.Path(); p.moveTo(x - w / 2, y - h / 2); p.lineTo(x + w / 2, y - h / 2); p.lineTo(x + w / 2, y + h / 2); p.lineTo(x - w / 2, y + h / 2); p.closePath(); plate.holes.push(p); };
  const py = 0.6, place = new Map<string, { x: number; y: number; w: number; h: number }>(); sockets.forEach((j, i) => place.set(j.id, { x: left + 0.35 + i * gap, y: py, w: 0.78, h: 0.62 })); const right = left + 0.35 + sockets.length * gap;
  if (usb) place.set(usb.id, { x: right + 0.02, y: 0.42, w: 0.52, h: 0.2 }); for (const p of place.values()) cut(p.x, p.y, p.w, p.h);
  const front = new THREE.ExtrudeGeometry(plate, { depth: 0.12, bevelEnabled: true, bevelSize: 0.015, bevelThickness: 0.015, bevelSegments: 2 }); front.translate(0, y0, D / 2 - 0.12); own(front, metal);
  const shell = new THREE.BoxGeometry(W - 0.06, H - 0.05, D - 0.1); shell.translate(0, y0 + H / 2, -0.08); const lid = new THREE.Mesh(shell, [metal, metal, metal, metal, black, metal]); lid.castShadow = lid.receiveShadow = true; scene.add(lid);
  const slots = new THREE.InstancedMesh(new THREE.BoxGeometry(0.05, 0.012, 1.5), black, Math.floor(W * 4.5)), at = new THREE.Object3D(); for (let i = 0; i < slots.count; i++) { at.position.set(-W / 2 + 0.5 + (i * (W - 1)) / (slots.count - 1), y0 + H - 0.022, -0.35); at.updateMatrix(); slots.setMatrixAt(i, at.matrix); } scene.add(slots);
  const feet = [-1, 1].flatMap((x) => [-1, 1].map((z) => { const g = new THREE.CylinderGeometry(0.17, 0.2, y0, 20); g.translate(x * (W / 2 - 0.5), y0 / 2, z * (D / 2 - 0.5)); return g; })); own(mergeGeometries(feet)!, black);

  // Ports: gold contacts inside, two small lights over each, and what it is for.
  const pins: THREE.BufferGeometry[] = [], hits: THREE.Mesh[] = [], leds = new Map<string, THREE.MeshBasicMaterial[]>(), lines = new Map<string, THREE.CatmullRomCurve3>();
  for (const j of jacks) { const p = place.get(j.id)!;
    if (!j.usb) for (let i = 0; i < 8; i++) { const g = new THREE.BoxGeometry(0.03, 0.02, 0.24); g.rotateX(0.35); g.translate(p.x - 0.22 + i * 0.063, y0 + p.y + 0.2, D / 2 - 0.13); pins.push(g); }
    const box = new THREE.Mesh(new THREE.BoxGeometry(j.usb ? 0.8 : gap * 0.94, 1.25, 0.3), new THREE.MeshBasicMaterial({ visible: false })); box.position.set(p.x, y0 + 0.72, D / 2); box.userData.id = j.id; hits.push(box); scene.add(box);
    leds.set(j.id, (j.usb ? [0] : [-0.24, 0.24]).map((dx) => { const m = new THREE.MeshBasicMaterial(), l = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.065, 0.03), m); l.position.set(p.x + dx, y0 + p.y + (j.usb ? 0.22 : 0.395), D / 2 + 0.01); scene.add(l); return m; }));
    const label = new THREE.Mesh(new THREE.PlaneGeometry(1.27, 0.38), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, map: drawn(480, 144, (c) => { c.fillStyle = "#0c131be0"; c.beginPath(); c.roundRect(6, 4, 468, 136, 18); c.fill(); c.fillStyle = "#f3f7fa"; c.textAlign = "center"; c.font = "700 66px system-ui, sans-serif"; c.fillText(j.usb ? "USB" : j.id.replace("port", ""), 240, 58, 460); c.fillStyle = "#e2eaf1"; c.font = "600 50px system-ui, sans-serif"; c.fillText(j.name, 240, 124, 470); }) })); label.position.set(p.x, y0 + 1.2, D / 2 + 0.018); scene.add(label); }
  if (pins.length) own(mergeGeometries(pins)!, gold, false);
  // Status light under a milky cover, the pinhole for reset, the console socket.
  const lx = W / 2 - 0.62, dome = translucent(new THREE.MeshStandardMaterial({ color: 0xf2f4f5, roughness: 0.42, emissive: 0x000000 }), 0xffffff, 0.9), cover = own(new THREE.SphereGeometry(0.2, 40, 20, 0, Math.PI * 2, 0, Math.PI / 2), dome, false); cover.rotation.x = Math.PI / 2; cover.scale.set(1, 0.55, 1); cover.position.set(lx, y0 + 1.02, D / 2 + 0.01);
  const collar = own(new THREE.TorusGeometry(0.215, 0.022, 12, 48), steel, false); collar.position.set(lx, y0 + 1.02, D / 2 + 0.012); const halo = new THREE.PointLight(0xffffff, 0, 3.4, 2); halo.position.set(lx, y0 + 1.02, D / 2 + 0.42); scene.add(halo);
  const hole = own(new THREE.CylinderGeometry(0.05, 0.05, 0.02, 20), black, false); hole.rotation.x = Math.PI / 2; hole.position.set(lx + 0.18, y0 + 0.36, D / 2 + 0.01); const serial = own(new THREE.BoxGeometry(0.36, 0.13, 0.02), black, false); serial.position.set(lx - 0.28, y0 + 0.36, D / 2 + 0.01);
  const small = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.2), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, map: drawn(440, 80, (c) => { c.fillStyle = "#0c131be0"; c.beginPath(); c.roundRect(4, 4, 432, 72, 14); c.fill(); c.fillStyle = "#e2eaf1"; c.font = "600 42px system-ui, sans-serif"; c.textAlign = "center"; c.fillText("Console", 108, 54); c.fillText("Reset", 292, 54); }) })); small.position.set(lx - 0.01, y0 + 0.57, D / 2 + 0.018); scene.add(small);

  // Bench, lamp and dust in its light.
  const bench = own(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({ color: 0x3a434e, metalness: 0.2, ...tiled(brushed(), 14, 14), normalScale: new THREE.Vector2(0.12, 0.12) }), false); bench.rotation.x = -Math.PI / 2;
  const cone = beam(11, 5.4, 0xbfd4ff, 0.2); cone.position.set(-2.4, 9.6, 1.4); cone.rotation.z = 0.16; scene.add(cone);
  const dust = particles(70, 0x9fb6d8, (i, t, v) => { const a = i * 2.39996, k = Math.sqrt((i + 0.5) / 70) * 3; v.set(-1.4 + Math.cos(a + t * 0.03) * k, 0.5 + ((i * 0.618 * 6 + t * 0.07) % 6), 1.4 + Math.sin(a + t * 0.03) * k); return 0.022; }); scene.add(dust.points);
  const key = new THREE.SpotLight(0xdfe9ff, 620, 30, 0.62, 0.8, 2); key.position.set(-2.4, 9.6, 4.6); key.target.position.set(0, 0.4, 0.6); scene.add(key, key.target);
  const frame = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.6, 1.7, 3.2) })), hover = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, 1.6, 1.7) })); scene.add(frame, hover);
  const around = (m: THREE.Mesh, id: string | null) => { const p = id ? place.get(id) : null; m.visible = !!p; if (!p) return; m.geometry.dispose(); const w = p.w + 0.12, h = p.h + 0.12, t = 0.03; m.geometry = mergeGeometries([[0, h / 2, w + t, t], [0, -h / 2, w + t, t], [-w / 2, 0, t, h], [w / 2, 0, t, h]].map(([x, y, a, b]) => { const g = new THREE.BoxGeometry(a, b, 0.03); g.translate(p.x + x, y0 + p.y + y, D / 2 + 0.02); return g; }))!; };

  // A cable for every port with a link.
  const cables = new THREE.Group(); scene.add(cables); const sheath = [0x2c6bd6, 0xe9edf0, 0xf0b429, 0x3aa76d, 0x8f63d2, 0xd6603c].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.45 }));
  let list = jacks, lamp: Lamp = { colour: "off", signal: "" }, flow: { line: THREE.CatmullRomCurve3; back: boolean; i: number; n: number }[] = [], over: string | null = null, wired = "";
  function wire() {
    const now = list.filter((j) => j.state === "ok" || j.state === "attention"), ids = now.map((j) => j.id).join(); if (ids === wired) return; wired = ids;
    for (const m of [...cables.children] as THREE.Mesh[]) { m.geometry.dispose(); cables.remove(m); } lines.clear();
    for (const j of now) { const p = place.get(j.id)!, i = jacks.indexOf(j), z = D / 2, y = y0 + p.y - 0.03, drift = (p.x / W) * 2.2;
      const line = new THREE.CatmullRomCurve3([[p.x, y, z + 0.05], [p.x, y, z + 0.75], [p.x + drift * 0.25, 0.32, z + 1.5], [p.x + drift, 0.075, z + 2.7], [p.x + drift * 2.6, 0.075, z + 5.2], [p.x + drift * 4.6, 0.075, z + 11]].map((a) => new THREE.Vector3(...(a as [number, number, number])))); lines.set(j.id, line);
      const tube = new THREE.Mesh(new THREE.TubeGeometry(line, 90, 0.065, 12), sheath[i % sheath.length]); tube.castShadow = tube.receiveShadow = true; const plug = new THREE.Mesh(new THREE.BoxGeometry(j.usb ? 0.4 : 0.52, j.usb ? 0.15 : 0.4, 0.62), j.usb ? steel : new THREE.MeshPhysicalMaterial({ color: 0xdfe8ee, roughness: 0.16, transparent: true, opacity: 0.62 })); plug.position.set(p.x, y, z + 0.18); plug.castShadow = true; cables.add(tube, plug); }
  }
  const MOST = 190, moving = particles(MOST, 0x8fd0ff, (i, t, v) => { const f = flow[i]; if (!f) return 0; const s = (t * 0.16 + f.i / f.n) % 1, k = f.back ? 1 - s : s; f.line.getPointAt(0.02 + k * 0.8, v); v.y += 0.085; return 0.12 * Math.min(1, k * 14, (1 - k) * 5); }); moving.points.renderOrder = 4; scene.add(moving.points);

  const stop = stage.tick((time) => {
    const t = still ? 0 : time, scale = host.clientHeight * stage.renderer.getPixelRatio() * 2; for (const p of [moving, dust]) (p.points.material as THREE.ShaderMaterial).uniforms.scale.value = scale; moving.step(t); dust.step(t);
    const lit = still || shines(lamp.signal, time), colour = LAMP[lamp.colour] ?? LAMP.white; dome.emissive.set(colour).multiplyScalar(lit ? 1.5 : 0.04); halo.color.set(colour); halo.intensity = lit && lamp.colour !== "off" ? 5 : 0;
    for (const j of list) { const busy = (j.mbpsIn ?? 0) + (j.mbpsOut ?? 0) > 0; leds.get(j.id)?.forEach((m, i) => { const out = !still && ((j.state === "attention" && time % 1.2 > 0.6) || (i === 1 && busy && Math.sin(time * 31 + j.id.length * 9) > 0.55)); m.color.set(LED[out ? "off" : j.state]).multiplyScalar(j.state === "off" || out ? 1 : 2.6); }); }
    return true;
  });
  const canvas = stage.renderer.domElement; let press = { x: 0, y: 0 };
  const hit = (e: PointerEvent) => (stage.pick(e, hits)?.object.userData.id as string | undefined) ?? null;
  canvas.addEventListener("pointermove", (e) => { if (e.buttons) return; const id = hit(e), b = host.getBoundingClientRect(); if (id !== over) { over = id; around(hover, id); canvas.style.cursor = id ? "pointer" : "grab"; stage.draw(); } on.over(id, { x: e.clientX - b.left, y: e.clientY - b.top }); });
  canvas.addEventListener("pointerleave", () => { over = null; around(hover, null); on.over(null, { x: 0, y: 0 }); stage.draw(); }); canvas.addEventListener("pointerdown", (e) => { press = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener("pointerup", (e) => { if (e.button === 0 && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 6) { const id = hit(e); if (id) on.pick(id); } });

  const c = stage.controls, aim = new THREE.Vector3(0, 0.62, 1.1), far = W * 1.18 + 2, home = new THREE.Vector3(-W * 0.14, far * 0.27 + 0.7, far * 0.93 + 0.9); c.minPolarAngle = 0.55; c.maxPolarAngle = 1.5; c.minAzimuthAngle = -1.15; c.maxAzimuthAngle = 1.15;
  stage.sun.target.position.set(0, 0, 1); stage.hour(17.2, false); stage.sun.intensity = 1.5; stage.sun.position.set(6, 9, 9); scene.environmentIntensity = 0.9; scene.background = new THREE.Color(0x111a24); scene.fog = new THREE.Fog(0x111a24, far * 1.1, far * 2.4);
  stage.grade({ exposure: 1.02, lift: [0.004, 0.008, 0.018], gain: [0.97, 1, 1.06], saturation: 1.1, shafts: 0 }); stage.look(home.clone().multiplyScalar(1.3).setX(-W), home, aim); around(hover, null); around(frame, null); wire();
  return {
    update(next: Jack[], light: Lamp, chosen: string | null) {
      list = next.filter((j) => place.has(j.id)); lamp = light; around(frame, chosen); wire();
      flow = list.flatMap((j) => { const line = lines.get(j.id); if (!line) return []; const a = dots(j.mbpsIn), b = dots(j.mbpsOut); return [...Array.from({ length: a }, (_, i) => ({ line, back: true, i, n: a })), ...Array.from({ length: b }, (_, i) => ({ line, back: false, i, n: b }))]; }).slice(0, MOST); stage.draw();
    },
    turn(by: number) { const o = stage.camera.position.clone().sub(aim).applyAxisAngle(new THREE.Vector3(0, 1, 0), by).add(aim); stage.look(stage.camera.position.clone(), o, aim); },
    zoom(by: number) { const o = stage.camera.position.clone().sub(aim).multiplyScalar(by); o.setLength(Math.min(far * 1.6, Math.max(far * 0.4, o.length()))); stage.look(stage.camera.position.clone(), o.add(aim), aim); },
    home() { stage.look(stage.camera.position.clone(), home, aim); },
    end() { stop(); stage.end(); },
  };
}
