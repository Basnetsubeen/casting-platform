import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { Reflector } from "three/examples/jsm/objects/Reflector.js";
import { sunAt, type Sun } from "./places";
import { skyAt } from "./textures";

/** 2: everything. 1: no shaded corners, smaller reflections. 0: no reflection or blur. */
export type Level = 0 | 1 | 2;
export type Stage = ReturnType<typeof createStage>;
type Grade = { exposure: number; lift: [number, number, number]; gain: [number, number, number]; saturation: number; shafts: number };

const SCREEN = "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";

/** Worked out from the depth picture at half size. Red: corners where little light gets in. Green: light in the air between the eye and what it sees, with the real shadows cut out of it. */
const ROOM = /* glsl */ `
varying vec2 vUv; uniform sampler2D tDepth; uniform highp sampler2DShadow tShadow; uniform mat4 unproject, project, toWorld, toLight; uniform vec3 eye, from, way, middle; uniform vec2 cone; uniform float radius, wide, air;
vec3 at(vec2 uv) { vec4 p = unproject * vec4(vec3(uv, texture2D(tDepth, uv).r) * 2.0 - 1.0, 1.0); return p.xyz / p.w; }
float lit(float depth, float grain) {
  vec4 w = toWorld * vec4(vec3(vUv, depth) * 2.0 - 1.0, 1.0); vec3 ray = w.xyz / w.w - eye; float end = length(ray); ray /= end;
  // Only the ball of air around the light's subject is looked through.
  float b = dot(ray, middle - eye), c = b * b - dot(middle - eye, middle - eye) + wide * wide; if (c <= 0.0) return 0.0;
  float start = max(0.0, b - sqrt(c)), part = (min(end, b + sqrt(c)) - start) / 24.0, sum = 0.0; if (part <= 0.0) return 0.0;
  for (int i = 0; i < 24; i++) {
    vec3 p = eye + ray * (start + part * (float(i) + grain)), d = p - from; vec4 s = toLight * vec4(p, 1.0); s.xyz /= s.w; float far = length(d), rim = length(p - middle) / wide;
    float shine = cone.x > 0.0 ? smoothstep(cone.x, cone.y, dot(d / far, way)) / (0.4 + far * far) * 6.0 : 1.0;
    if (shine > 0.0) sum += texture(tShadow, s.xyz) * shine * (1.0 - rim * rim);
  }
  // Dust sends most light onwards, so air is brightest when we look towards the light.
  float ahead = dot(ray, way), toward = 0.64 / pow(1.36 + 1.2 * ahead, 1.5); return sum * part / wide * (0.35 + toward);
}
void main() {
  float depth = texture2D(tDepth, vUv).r, grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))), haze = air > 0.0 ? lit(depth, grain) * air : 0.0;
  if (depth >= 1.0 || radius == 0.0) { gl_FragColor = vec4(1.0, haze, 0.0, 1.0); return; }
  vec3 p = at(vUv), n = normalize(cross(dFdx(p), dFdy(p)));
  float turn = grain * 6.2831853, dark = 0.0;
  for (int i = 0; i < 12; i++) {
    float f = (float(i) + 0.5) / 12.0, a = turn + float(i) * 2.3999632, z = 1.0 - f;
    vec3 d = vec3(cos(a) * sqrt(1.0 - z * z), sin(a) * sqrt(1.0 - z * z), z);
    d *= sign(dot(d, n) + 0.0001);
    vec3 s = p + n * radius * 0.04 + d * radius * mix(0.15, 1.0, f * f);
    vec4 c = project * vec4(s, 1.0); vec2 uv = c.xy / c.w * 0.5 + 0.5;
    float found = at(uv).z;
    dark += step(s.z + radius * 0.02, found) * smoothstep(0.0, 1.0, radius / abs(p.z - found));
  }
  gl_FragColor = vec4(1.0 - dark / 12.0, haze, 0.0, 1.0);
}`;

/** How far each moving thing went since the last picture. */
const MOVED = { vertexShader: "uniform mat4 was; varying vec4 vNow, vWas; void main() { vNow = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0); vWas = was * vec4(position, 1.0); gl_Position = vNow; }",
  fragmentShader: "uniform sampler2D tDepth; uniform vec2 texel; varying vec4 vNow, vWas; void main() { if (texture2D(tDepth, gl_FragCoord.xy * texel * 2.0).r < gl_FragCoord.z - 0.0008) discard; gl_FragColor = vec4((vNow.xy / vNow.w - vWas.xy / vWas.w) * 0.5, 0.0, 1.0); }" };

/** Motion blur, lit air, glow, the ACES film curve and the colour grade, in one pass over the finished picture. */
const FINISH = /* glsl */ `
varying vec2 vUv; uniform sampler2D tColor, tDepth, tRoom, tMoved; uniform mat4 toWorld, before; uniform vec3 haze, lift, gain; uniform vec2 texel;
uniform float corners, blur, moved, exposure, saturation, glow;
#include <tonemapping_pars_fragment>
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main() {
  float depth = texture2D(tDepth, vUv).r;
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 c = texture2D(tColor, vUv).rgb;
  if (blur > 0.0) {
    vec4 w = toWorld * vec4(vec3(vUv, depth) * 2.0 - 1.0, 1.0), q = before * vec4(w.xyz / w.w, 1.0);
    vec2 v = vUv - (q.xy / q.w * 0.5 + 0.5);
    // A smaller copy of the picture reaches past the edge of a moving thing, so the edge is blurred too.
    if (moved > 0.0) { vec4 m = textureLod(tMoved, vUv, 2.5); v = mix(v, m.xy / max(m.a, 0.01), smoothstep(0.03, 0.25, m.a)); }
    v *= blur; float far = length(v); v *= min(1.0, 0.035 / max(far, 0.00001));
    if (far > texel.x) { for (int i = 1; i < 9; i++) c += texture2D(tColor, vUv - v * ((float(i) + grain - 0.5) / 8.0 - 0.5)).rgb; c /= 9.0; }
  }
  vec2 room = vec2(0.0); if (corners + haze.r > 0.0) for (int x = -1; x < 2; x++) for (int y = -1; y < 2; y++) room += texture2D(tRoom, vUv + vec2(float(x), float(y)) * texel * 2.5).rg / 9.0;
  if (corners > 0.0) c *= mix(1.0, room.r, corners);
  if (glow > 0.0) {
    vec3 g = vec3(0.0); vec2 o = texel * 6.0;
    for (int i = 0; i < 4; i++) { vec2 d = vec2(i < 2 ? 1.0 : -1.0, mod(float(i), 2.0) < 0.5 ? 1.0 : -1.0); g += textureLod(tColor, vUv + d * o, 3.0).rgb + textureLod(tColor, vUv + d * o * 3.0, 4.5).rgb; }
    g /= 8.0; c += max(g - 0.75, 0.0) * glow;
  }
  c += haze * room.g;
  // ACES alone turns bright colours white. Ours say what state a thing is in, so most of the hue is kept.
  c *= exposure; vec3 curve = ACESFilmicToneMapping(c); c = mix(curve, min(c * luma(curve) / max(luma(c), 0.0001), 1.0), 0.65); c = mix(vec3(luma(c)), c, saturation); c = pow(max(c * gain + lift * (1.0 - c), 0.0), vec3(1.0));
  c *= 1.0 - 0.32 * smoothstep(0.35, 0.95, length(vUv - 0.5) * 1.15);
  gl_FragColor = vec4(mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)) + (grain - 0.5) / 255.0, 1.0);
}`;

const SMALLER = { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter } as const;

/** Lets light through a thin thing, such as a leaf or a plastic cover: bright on the far side of the light, soft at the edge of the shadow. `inside` is for a cover with a lamp in its middle: how far light spreads under the surface before half of it is lost. */
export function translucent<M extends THREE.MeshStandardMaterial>(material: M, colour: THREE.ColorRepresentation, strength = 1, inside = 0): M {
  const through = { value: new THREE.Color(colour).multiplyScalar(strength) };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.through = through;
    // Subsurface scattering (Burley's two-part profile): each colour spreads its own way, so the middle is nearly white and the edge keeps the colour.
    if (inside) shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nuniform mat4 modelViewMatrix;").replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
      { vec3 lamp = modelViewMatrix[3].xyz, ray = -normalize(vViewPosition); float off = length(cross(ray, lamp)); vec3 spread = ${inside.toFixed(3)} * (0.45 + emissive / max(0.001, max(emissive.r, max(emissive.g, emissive.b))));
        vec3 s = off / spread; totalEmissiveRadiance = (emissive + 0.12 * max(emissive.r, max(emissive.g, emissive.b)) * exp(-3.0 * s)) * (exp(-s) + exp(-s / 3.0)) * 0.9; }`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nuniform vec3 through;").replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
      #if NUM_DIR_LIGHTS > 0
      { vec3 L = directionalLights[0].direction; float back = pow(saturate(dot(normalize(vViewPosition), -normalize(L + normal * 0.35))), 3.0) * 1.6 + saturate(0.55 - dot(normal, L) * 0.55) * 0.3;
        reflectedLight.directDiffuse += directionalLights[0].color * through * back; }
      #endif`);
  };
  return material;
}

/** A cone of light in dusty air. */
export function beam(length: number, wide: number, colour: THREE.ColorRepresentation, strength: number) {
  const shape = new THREE.CylinderGeometry(0.12, wide, length, 48, 1, true); shape.translate(0, -length / 2, 0);
  return new THREE.Mesh(shape, new THREE.ShaderMaterial({
    uniforms: { colour: { value: new THREE.Color(colour) }, strength: { value: strength }, length: { value: length } }, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    vertexShader: "varying vec3 vN, vV; varying float vY; void main() { vec4 p = modelViewMatrix * vec4(position, 1.0); vN = normalMatrix * normal; vV = -p.xyz; vY = position.y; gl_Position = projectionMatrix * p; }",
    fragmentShader: "varying vec3 vN, vV; varying float vY; uniform vec3 colour; uniform float strength, length; void main() { float edge = pow(abs(dot(normalize(vN), normalize(vV))), 2.2), down = 1.0 + vY / length; gl_FragColor = vec4(colour * strength * edge * down * down, 1.0); }",
  }));
}

/** Moving dots. `place` sets where dot i is at a time, and returns its size. */
export function particles(count: number, colour: THREE.ColorRepresentation, place: (i: number, time: number, to: THREE.Vector3) => number) {
  const shape = new THREE.BufferGeometry(), where = new Float32Array(count * 3), size = new Float32Array(count), v = new THREE.Vector3();
  shape.setAttribute("position", new THREE.BufferAttribute(where, 3)); shape.setAttribute("size", new THREE.BufferAttribute(size, 1));
  const points = new THREE.Points(shape, new THREE.ShaderMaterial({
    uniforms: { colour: { value: new THREE.Color(colour) }, scale: { value: 500 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: "attribute float size; uniform float scale; void main() { vec4 p = modelViewMatrix * vec4(position, 1.0); gl_PointSize = size * scale / -p.z; gl_Position = size > 0.0 ? projectionMatrix * p : vec4(0.0, 0.0, 2.0, 1.0); }",
    fragmentShader: "uniform vec3 colour; void main() { float d = length(gl_PointCoord - 0.5) * 2.0; if (d > 1.0) discard; gl_FragColor = vec4(colour * (exp(-d * d * 5.0) * 3.0), 1.0); }",
  }));
  points.frustumCulled = false;
  return { points, step(time: number) { for (let i = 0; i < count; i++) { size[i] = place(i, time, v); v.toArray(where, i * 3); } shape.attributes.position.needsUpdate = shape.attributes.size.needsUpdate = true; } };
}

/** Rain as short lines or snow as soft dots, over a square `wide` across. `much` is 0 to 1. */
export function falling(kind: "rain" | "snow", much: number, wide: number, high: number) {
  const rain = kind === "rain", n = Math.round((rain ? 1400 : 900) * much), shape = new THREE.BufferGeometry(), seed = new Float32Array(n * (rain ? 2 : 1) * 3), end = new Float32Array(n * (rain ? 2 : 1)), one = (i: number, k: number) => { const v = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return v - Math.floor(v); };
  for (let i = 0; i < n; i++) for (let e = 0; e < (rain ? 2 : 1); e++) { const j = rain ? i * 2 + e : i; seed.set([one(i, 1), one(i, 2), one(i, 3)], j * 3); end[j] = e; }
  shape.setAttribute("position", new THREE.BufferAttribute(seed, 3)); shape.setAttribute("end", new THREE.BufferAttribute(end, 1));
  const time = { value: 0 }, material = new THREE.ShaderMaterial({ uniforms: { time, wide: { value: wide }, high: { value: high }, size: { value: 1 } }, transparent: true, depthWrite: false,
    vertexShader: `attribute float end; uniform float time, wide, high, size; varying float show; void main() { float t = fract(position.y + time * ${rain ? "(0.9 + position.x * 0.3)" : "(0.05 + position.x * 0.03)"}); vec3 p = vec3((position.x - 0.5) * wide, (1.0 - t) * high + end * ${rain ? "0.42" : "0.0"}, (position.z - 0.5) * wide);
      ${rain ? "p.x += end * 0.05;" : "p.x += sin(time * 0.7 + position.z * 40.0) * 0.25; p.z += cos(time * 0.6 + position.x * 40.0) * 0.25;"} vec4 q = modelViewMatrix * vec4(p, 1.0); show = smoothstep(1.0, 3.0, -q.z); gl_PointSize = size * 60.0 / -q.z; gl_Position = projectionMatrix * q; }`,
    fragmentShader: rain ? "varying float show; void main() { gl_FragColor = vec4(0.72, 0.8, 0.9, 0.3 * show); }" : "varying float show; void main() { float d = length(gl_PointCoord - 0.5) * 2.0; if (d > 1.0) discard; gl_FragColor = vec4(vec3(1.05), (1.0 - d * d) * 0.85 * show); }" });
  const mesh = rain ? new THREE.LineSegments(shape, material) : new THREE.Points(shape, material); mesh.frustumCulled = false; mesh.renderOrder = 5;
  return { mesh, step(at: number, ratio: number) { time.value = at % 1000; material.uniforms.size.value = ratio; }, end() { shape.dispose(); material.dispose(); } };
}

/** Leaves of a tree, with the sun shining through. */
export const leaves = () => translucent(new THREE.MeshStandardMaterial({ color: 0x4f7a3a, roughness: 0.75, flatShading: true }), 0x7fb23a, 0.42);

/** A scene with a camera, a sky, a sun and the finishing passes. It draws only while something moves and it can be seen. */
export function createStage(host: HTMLElement, options: { still: boolean; fov: number; /** Width against height that shows everything. A narrower screen gets a wider lens. */ wide: number; ground: number; shadow: number; corner: number }) {
  // Without a real graphics chip this throws, and the page keeps its plain version.
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "low-power", failIfMajorPerformanceCaveat: true });
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.toneMapping = THREE.NoToneMapping;
  const canvas = renderer.domElement; canvas.setAttribute("aria-hidden", "true"); host.append(canvas);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(options.fov, 1, 0.5, 220), controls = new OrbitControls(camera, canvas);
  controls.enableDamping = !options.still; controls.dampingFactor = 0.08; controls.enablePan = false; controls.enableZoom = false;
  // One finger up or down still scrolls the page.
  canvas.style.touchAction = "pan-y";
  const sun = new THREE.DirectionalLight(0xffffff, 3); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.radius = 5; sun.shadow.normalBias = 0.03; sun.shadow.bias = -0.0004;
  Object.assign(sun.shadow.camera, { left: -options.shadow, right: options.shadow, top: options.shadow, bottom: -options.shadow, near: 1, far: 90 }); scene.add(sun, sun.target);
  const wrap = new THREE.PMREMGenerator(renderer);

  let level: Level = (window.devicePixelRatio > 1.4 || (navigator.hardwareConcurrency ?? 4) > 4) ? 2 : 1, mirror: Reflector | null = null, sky: THREE.Texture | null = null, around: THREE.WebGLRenderTarget | null = null;
  const target = () => { const t = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: level === 2 ? 4 : level === 1 ? 2 : 0, ...SMALLER }); t.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType); return t; };
  let picture = target(); const room = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false, type: THREE.HalfFloatType }), went = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, ...SMALLER }); renderer.setClearAlpha(0);
  const pass = (fragmentShader: string, uniforms: Record<string, unknown>) => new THREE.ShaderMaterial({ vertexShader: SCREEN, fragmentShader, depthTest: false, depthWrite: false, uniforms: Object.fromEntries(Object.entries(uniforms).map(([k, value]) => [k, { value }])) });
  const inRoom = pass(ROOM, { tDepth: null, tShadow: null, unproject: new THREE.Matrix4(), project: new THREE.Matrix4(), toWorld: new THREE.Matrix4(), toLight: new THREE.Matrix4(), eye: new THREE.Vector3(), from: new THREE.Vector3(), way: new THREE.Vector3(), middle: new THREE.Vector3(), cone: new THREE.Vector2(), radius: 0, wide: 1, air: 0 });
  const movers = new THREE.Scene(), pairs: { of: THREE.Mesh; twin: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; was: THREE.Matrix4 }[] = []; movers.matrixWorldAutoUpdate = false;
  const finish = pass(FINISH, { tColor: null, tDepth: null, tRoom: room.texture, tMoved: went.texture, toWorld: new THREE.Matrix4(), before: new THREE.Matrix4(), haze: new THREE.Vector3(), lift: new THREE.Vector3(), gain: new THREE.Vector3(1, 1, 1), texel: new THREE.Vector2(), corners: 0, blur: 0, moved: 0, exposure: 1, saturation: 1, glow: 0.5 });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)), flat = new THREE.Scene(), eye = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); quad.frustumCulled = false; flat.add(quad);
  const run = (m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null) => { quad.material = m; renderer.setRenderTarget(to); renderer.render(flat, eye); };

  /** Wet stone or a polished bench: sharp under the thing it reflects, softer and fainter further away. */
  function reflect() {
    if (mirror) { scene.remove(mirror); mirror.dispose(); mirror.geometry.dispose(); mirror = null; }
    if (level === 0 || !options.ground) return;
    const side = level === 2 ? 1024 : 512;
    mirror = new Reflector(new THREE.PlaneGeometry(options.ground, options.ground), { textureWidth: side, textureHeight: side, clipBias: 0.002, multisample: level === 2 ? 4 : 0, shader: {
      name: "wet", uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null } },
      vertexShader: "uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vP; void main() { vUv = textureMatrix * vec4(position, 1.0); vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
      fragmentShader: `uniform sampler2D tDiffuse; varying vec4 vUv; varying vec3 vP;
        void main() { vec2 uv = vUv.xy / vUv.w; vec3 eye = normalize(cameraPosition - vP); float far = distance(cameraPosition, vP), soft = 0.0035, turn = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) * 6.283; vec3 c = vec3(0.0);
          for (int i = 0; i < 8; i++) { float a = turn + float(i) * 2.4, r = soft * sqrt((float(i) + 0.5) / 8.0); c += texture2D(tDiffuse, uv + vec2(cos(a), sin(a) * 2.2) * r).rgb; }
          float facing = 0.1 + 0.62 * pow(1.0 - max(eye.y, 0.0), 2.6); gl_FragColor = vec4(min(c / 8.0, 6.0), facing * (1.0 - smoothstep(${(options.ground * 0.2).toFixed(1)}, ${(options.ground * 0.48).toFixed(1)}, length(vP.xz)))); }` } });
    const m = mirror.material as THREE.ShaderMaterial; m.transparent = true; m.depthWrite = false; mirror.rotation.x = -Math.PI / 2; mirror.position.y = 0.012; mirror.renderOrder = 1; scene.add(mirror);
  }
  reflect();

  let waiting = 0, seen = true, moving = false, gone = false, last = 0, slow: number[] = [], drawn = 0, glide: { from: THREE.Vector3; to: THREE.Vector3; t: number } | null = null;
  const ticks = new Set<(time: number, delta: number) => boolean | void>(), before = new THREE.Matrix4(), now = new THREE.Matrix4(), v = new THREE.Vector3(); let grade: Grade = { exposure: 1, lift: [0, 0, 0], gain: [1, 1, 1], saturation: 1, shafts: 0 }, air: { light: THREE.DirectionalLight | THREE.SpotLight; wide: number } = { light: sun, wide: options.shadow * 1.3 };
  function size() {
    const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight), ratio = Math.min(window.devicePixelRatio, level === 2 ? 2 : level === 1 ? 1.25 : 1);
    renderer.setPixelRatio(ratio); renderer.setSize(w, h); picture.setSize(Math.round(w * ratio), Math.round(h * ratio)); for (const t of [room, went]) t.setSize(Math.round(w * ratio / 2), Math.round(h * ratio / 2));
    finish.uniforms.texel.value.set(1 / (w * ratio), 1 / (h * ratio)); camera.aspect = w / h; camera.fov = 2 * THREE.MathUtils.RAD2DEG * Math.atan(Math.tan(options.fov / 2 * THREE.MathUtils.DEG2RAD) * Math.max(1, options.wide / camera.aspect)); camera.updateProjectionMatrix(); last = 0; draw();
  }
  function lower() { if (!level) return; level = (level - 1) as Level; picture.depthTexture?.dispose(); picture.dispose(); picture = target(); reflect(); size(); }
  function frame(at: number) {
    waiting = 0; if (gone || !seen || document.hidden) return;
    // 30 pictures a second are enough for moving dots. A turning camera gets them all.
    const turning = moving || !!glide; if (!turning && last && at - last < 30) { waiting = requestAnimationFrame(frame); return; }
    const fresh = !last, delta = last ? Math.min(0.1, (at - last) / 1000) : 0.016;
    // The first pictures are slow everywhere: the shaders are still being built. The middle value ignores a single hiccup.
    if (turning && last && ++drawn > 40) { slow.push(at - last); if (slow.length === 30) { if (slow.sort((a, b) => a - b)[15] > 30) lower(); slow = []; } }
    last = at;
    if (glide) { glide.t = Math.min(1, glide.t + delta / 1.4); camera.position.lerpVectors(glide.from, glide.to, 1 - (1 - glide.t) ** 3); if (glide.t === 1) glide = null; }
    moving = controls.update(delta); let more = false; for (const t of ticks) more = !!t(at / 1000, delta) || more;
    camera.updateMatrixWorld(); now.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); if (fresh || !turning) before.copy(now);
    renderer.setRenderTarget(picture); renderer.render(scene, camera);
    const u = finish.uniforms, c = inRoom.uniforms, d = picture.depthTexture, { light, wide } = air, lit = level && light.shadow.map ? grade.shafts : 0, blur = !options.still && level > 0;
    if (level === 2 || lit) {
      c.tDepth.value = d; c.unproject.value.copy(camera.projectionMatrixInverse); c.project.value.copy(camera.projectionMatrix); c.toWorld.value.copy(now).invert(); c.eye.value.copy(camera.position); c.radius.value = level === 2 ? options.corner : 0; c.air.value = lit;
      c.tShadow.value = light.shadow.map?.depthTexture ?? null; c.toLight.value.copy(light.shadow.matrix); c.from.value.copy(light.position); c.way.value.copy(light.target.position).sub(light.position).normalize(); c.middle.value.copy(light.target.position); c.wide.value = wide;
      if (light instanceof THREE.SpotLight) c.cone.value.set(Math.cos(light.angle), Math.cos(light.angle * (1 - light.penumbra))); run(inRoom, room);
    }
    let any = false; for (const p of pairs) { const m = p.twin.material.uniforms; m.was.value.multiplyMatrices(before, p.was); m.tDepth.value = d; m.texel.value = u.texel.value; any ||= !p.was.equals(p.of.matrixWorld); p.twin.matrixWorld.copy(p.of.matrixWorld); p.was.copy(p.of.matrixWorld); }
    any &&= blur && !fresh; if (any) { renderer.setRenderTarget(went); renderer.render(movers, camera); }
    u.tColor.value = picture.texture; u.tDepth.value = d; u.toWorld.value.copy(now).invert(); u.before.value.copy(before); u.corners.value = level === 2 ? 0.85 : 0; /* the same streak on a 60 and a 120 Hz screen */ u.blur.value = blur ? Math.min(2.4, 0.016 / delta) : 0; u.moved.value = any ? 1 : 0; u.glow.value = level ? 0.5 : 0;
    u.exposure.value = grade.exposure; u.lift.value.set(...grade.lift); u.gain.value.set(...grade.gain); u.saturation.value = grade.saturation; u.haze.value.set(light.color.r, light.color.g, light.color.b).multiplyScalar(lit ? 1 : 0);
    run(finish, null); before.copy(now);
    // Turning the camera may have asked for the next picture already. draw() never asks twice.
    if ((more && !options.still) || moving || glide) draw(); else if (!waiting) last = 0;
  }
  function draw() { if (!waiting && !gone) waiting = requestAnimationFrame(frame); }
  controls.addEventListener("change", draw); controls.addEventListener("start", () => { glide = null; });
  const box = new ResizeObserver(size), view = new IntersectionObserver(([e]) => { seen = e.isIntersecting; last = 0; if (seen) draw(); }), wake = () => { last = 0; draw(); };
  box.observe(host); view.observe(host); document.addEventListener("visibilitychange", wake);

  const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
  return {
    /** Puts a solid thing in the scene. It takes shadows, and throws one unless told not to. */
    own(shape: THREE.BufferGeometry, material: THREE.Material, shadow = true) { const o = new THREE.Mesh(shape, material); o.castShadow = shadow; o.receiveShadow = true; scene.add(o); return o; },
    scene, camera, controls, renderer, sun, draw, lower, level: () => level, still: options.still,
    /** Called for every picture. Return true to keep going. */
    tick(work: (time: number, delta: number) => boolean | void) { ticks.add(work); draw(); return () => { ticks.delete(work); }; },
    /** The light that is seen in the air, instead of the sun. `wide` is how far around its target. */
    air(light: THREE.SpotLight, wide: number) { air = { light, wide }; },
    /** Things that move by themselves are blurred by their own speed. */
    moves(...list: THREE.Mesh[]) { for (const of of list) { const twin = new THREE.Mesh(of.geometry, new THREE.ShaderMaterial({ ...MOVED, uniforms: { was: { value: new THREE.Matrix4() }, tDepth: { value: null }, texel: { value: null } } })); twin.frustumCulled = twin.matrixAutoUpdate = twin.matrixWorldAutoUpdate = false; movers.add(twin); pairs.push({ of, twin, was: new THREE.Matrix4() }); } },
    grade(g: Partial<Grade>) { grade = { ...grade, ...g }; draw(); },
    /** Sky, sun and reflections for an hour of the day, or for where the sun really is. `cloud` is 0 to 1, or null when it isn't known. */
    hour(when: number | Sun, backdrop = true, cloud: number | null = null) {
      const s = typeof when === "number" ? sunAt(when) : when; sky?.dispose(); around?.dispose(); sky = skyAt(s, cloud); around = wrap.fromEquirectangular(sky); scene.environment = around.texture; if (backdrop) scene.background = sky;
      const night = s.y < 0.02, low = Math.max(0, 1 - s.y * 3); sun.color.set(night ? 0x9db8ff : new THREE.Color(1, 0.93 - low * 0.3, 0.82 - low * 0.5)); sun.intensity = (night ? 0.55 : 1.4 + Math.min(1, s.y * 2.2) * 2.4) * (1 - (cloud ?? 0) * 0.82);
      sun.position.set(night ? -s.x : s.x, night ? Math.max(0.35, -s.y) : Math.max(0.1, s.y), night ? 0.8 : s.z).multiplyScalar(40).add(sun.target.position); renderer.shadowMap.needsUpdate = true; draw(); return { night, low };
    },
    /** Moves the camera there, or jumps when motion is switched off. */
    look(from: THREE.Vector3 | null, to: THREE.Vector3, at: THREE.Vector3) { controls.target.copy(at); if (from && !options.still) { camera.position.copy(from); glide = { from: from.clone(), to: to.clone(), t: 0 }; } else camera.position.copy(to); controls.update(); draw(); },
    /** A sign standing on `place`. It keeps its size in screen pixels, so it can be read from any distance, and it isn't in the reflections. */
    sign(material: THREE.SpriteMaterial, place: THREE.Vector3, wide: number, high: number) {
      const sign = new THREE.Sprite(material); material.sizeAttenuation = false; sign.position.copy(place); sign.center.set(0.5, 0); sign.renderOrder = 6; scene.add(sign);
      sign.onBeforeRender = (_, __, eye) => { const one = eye !== camera ? 0 : (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / Math.max(1, host.clientHeight); sign.scale.set(wide * one, high * one, 1); sign.updateMatrixWorld(); };
      return sign;
    },
    /** The camera's place, and the buttons under the picture. It comes in from `from`. */
    steer(from: THREE.Vector3, home: THREE.Vector3, aim: THREE.Vector3) {
      const far = home.distanceTo(aim), at = () => camera.position.clone(), off = () => at().sub(aim); this.look(from, home, aim);
      return {
        turn: (by: number) => this.look(at(), off().applyAxisAngle(new THREE.Vector3(0, 1, 0), by).add(aim), aim),
        zoom: (by: number) => { const o = off().multiplyScalar(by); this.look(at(), o.setLength(Math.min(far * 1.6, Math.max(far * 0.4, o.length()))).add(aim), aim); },
        home: () => this.look(at(), home, aim),
      };
    },
    /** Pointing and clicking. A drag turns the camera, so it never counts as a click. */
    hand<T>(hit: (e: PointerEvent) => T | null, over: (it: T | null, at: { x: number; y: number }) => void, open: (it: T) => void) {
      let press = { x: 0, y: 0 };
      canvas.addEventListener("pointermove", (e) => { if (e.buttons) return; const it = hit(e), b = host.getBoundingClientRect(); canvas.style.cursor = it === null ? "grab" : "pointer"; over(it, { x: e.clientX - b.left, y: e.clientY - b.top }); });
      canvas.addEventListener("pointerleave", () => over(null, { x: 0, y: 0 }));
      canvas.addEventListener("pointerdown", (e) => { press = { x: e.clientX, y: e.clientY }; });
      canvas.addEventListener("pointerup", (e) => { if (e.button === 0 && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 6) { const it = hit(e); if (it !== null) open(it); } });
    },
    pick(e: { clientX: number; clientY: number }, among: THREE.Object3D[]) { const b = canvas.getBoundingClientRect(); mouse.set(((e.clientX - b.left) / b.width) * 2 - 1, 1 - ((e.clientY - b.top) / b.height) * 2); ray.setFromCamera(mouse, camera); return ray.intersectObjects(among, false)[0] ?? null; },
    /** Where a point of the scene is inside the host, for a label. */
    spot(p: THREE.Vector3) { v.copy(p).project(camera); return { x: (v.x * 0.5 + 0.5) * host.clientWidth, y: (0.5 - v.y * 0.5) * host.clientHeight }; },
    end() {
      gone = true; cancelAnimationFrame(waiting); box.disconnect(); view.disconnect(); document.removeEventListener("visibilitychange", wake); controls.dispose(); mirror?.dispose();
      scene.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose(); for (const x of m.material ? [m.material].flat() : []) { for (const t of Object.values(x)) if ((t as THREE.Texture)?.isTexture) (t as THREE.Texture).dispose(); x.dispose(); } });
      sky?.dispose(); around?.dispose(); wrap.dispose(); picture.depthTexture?.dispose(); picture.dispose(); room.dispose(); went.dispose(); inRoom.dispose(); for (const p of pairs) p.twin.material.dispose(); finish.dispose(); quad.geometry.dispose(); renderer.dispose(); renderer.forceContextLoss(); canvas.remove();
    },
  };
}
