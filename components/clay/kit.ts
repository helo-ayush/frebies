/** Small sculpting kit: soft solids, clay material, springs and studio light. Shared by the Stage and the Images cards. */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** The clay colours, shared by the home page and the app. */
export const INK = { coral: "#f2552c", cream: "#fff1dc", paper: "#fffaf1", sun: "#f8b62d", pine: "#125544", moss: "#3f8c6a", leaf: "#8fbf7f", blush: "#f7c4b2", deep: "#0b3a2e" };

/* ---------- Movement ---------- */

/** A weight on a spring. `k` is how eager it is, `c` how quickly it settles. */
export class Spring {
  v = 0;
  to: number;
  private was: number;
  /** How fast its goal wanders by itself, as it does while an object only breathes. */
  private drift = 0;
  /** For one that leans on a neighbour and so never quite arrives: how many times further off it may be and still count as at rest. */
  slack = 1;
  constructor(public x = 0, public k = 120, public c = 14) { this.to = this.was = x; }
  step(dt: number) {
    if (dt > 0) { const d = Math.abs(this.to - this.was) / dt; this.was = this.to; this.drift = Math.max(d < 0.06 ? d : 0, this.drift * (1 - Math.min(1, dt * 0.5))); }
    this.v += (-(this.x - this.to) * this.k - this.v * this.c) * dt;
    this.x += this.v * dt;
  }
  set(x: number) { this.x = this.to = this.was = x; this.v = this.drift = 0; }
  /** Really on its way somewhere. Following a slow breath does not count: that would keep the whole page drawing at full speed for ever. */
  get busy() { return Math.abs(this.v) > 0.002 * this.slack + this.drift * 1.6 || Math.abs(this.x - this.to) > 0.0008 * this.slack + (this.drift * 1.6 * this.c) / this.k; }
}

export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const mixNum = (a: number, b: number, t: number) => a + (b - a) * t;

/** While the page scrolls, the stage and the cards take turns to draw, so scrolling itself never waits for them. */
let turnAt = 0, turnNow = 0;
export function turn(now: number) { if (now !== turnAt) { turnAt = now; turnNow++; } return turnNow; }

/* ---------- Outlines ---------- */

export interface Outline { p: THREE.Vector2[]; n: THREE.Vector2[] }

/** A closed counter-clockwise polygon whose corners are rounded; long sides are cut into short steps so they can bend. */
export function roundedPoly(points: [number, number, number][], seg = 7, stride = 0.22): Outline {
  const p: THREE.Vector2[] = [], n: THREE.Vector2[] = [];
  const count = points.length;
  const corners = points.map(([x, y, r], i) => {
    const cur = new THREE.Vector2(x, y);
    const a = points[(i + count - 1) % count], b = points[(i + 1) % count];
    const din = new THREE.Vector2(x - a[0], y - a[1]).normalize();
    const dout = new THREE.Vector2(b[0] - x, b[1] - y).normalize();
    const turn = Math.atan2(din.x * dout.y - din.y * dout.x, din.dot(dout));
    const t = r * Math.tan(Math.abs(turn) / 2);
    const nin = new THREE.Vector2(din.y, -din.x);
    const side = turn >= 0 ? 1 : -1;
    const center = cur.clone().addScaledVector(din, -t).addScaledVector(nin, -r * side);
    return { nin, turn, r, side, center };
  });
  corners.forEach((c, i) => {
    for (let k = 0; k <= seg; k++) {
      const a = (c.turn * k) / seg;
      const nn = c.nin.clone().rotateAround(new THREE.Vector2(), a);
      p.push(c.center.clone().addScaledVector(nn, c.r * c.side));
      n.push(nn);
    }
    const last = p[p.length - 1];
    const next = corners[(i + 1) % count];
    const start = next.center.clone().addScaledVector(next.nin, next.r * next.side);
    const steps = Math.floor(last.distanceTo(start) / stride);
    for (let k = 1; k < steps; k++) { p.push(last.clone().lerp(start, k / steps)); n.push(next.nin.clone()); }
  });
  return { p, n };
}

export const roundedRect = (w: number, h: number, r: number, seg = 7, stride = 0.22) =>
  roundedPoly([[-w / 2, -h / 2, r], [w / 2, -h / 2, r], [w / 2, h / 2, r], [-w / 2, h / 2, r]], seg, stride);

/** Any outline given as a distance for each angle. */
export function polar(radius: (angle: number) => number, count = 120): Outline {
  const at = (i: number) => { const a = (i / count) * Math.PI * 2; const r = radius(a); return new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r); };
  const p = Array.from({ length: count }, (_, i) => at(i));
  const n = p.map((_, i) => { const d = at(i + 0.5).sub(at(i - 0.5)).normalize(); return new THREE.Vector2(d.y, -d.x); });
  return { p, n };
}

/* ---------- Solids ---------- */

/** A cushion cut to an outline: soft edge, faces that can swell a little. */
export function cushion({ p, n }: Outline, depth: number, edge: number, puff = 0, rings = 4, round = 6, back = true): THREE.BufferGeometry {
  const N = p.length;
  const inner = p.map((v, i) => v.clone().addScaledVector(n[i], -edge));
  const c = inner.reduce((a, v) => a.add(v), new THREE.Vector2()).divideScalar(N);
  const pos: number[] = [], idx: number[] = [];
  const h = depth / 2 - edge;
  const swell = (s: number) => puff * (1 - s * s) * (1 - s * s * 0.35);
  pos.push(c.x, c.y, h + edge + swell(0));
  let rows = 0;
  const ring = (f: (i: number) => [number, number, number]) => { for (let i = 0; i < N; i++) pos.push(...f(i)); rows++; };
  for (let r = 1; r <= rings; r++) { const s = r / rings; ring((i) => [mixNum(c.x, inner[i].x, s), mixNum(c.y, inner[i].y, s), h + edge + swell(s)]); }
  for (let k = 1; k <= round; k++) { const a = (k / round) * (Math.PI / 2); ring((i) => [inner[i].x + n[i].x * edge * Math.sin(a), inner[i].y + n[i].y * edge * Math.sin(a), h + edge * Math.cos(a)]); }
  // The back is one flat fan, or nothing at all when the solid sits on something.
  if (back) for (let k = h > 0.001 ? 0 : 1; k <= round; k++) { const a = Math.PI / 2 + (k / round) * (Math.PI / 2); ring((i) => [inner[i].x + n[i].x * edge * Math.sin(a), inner[i].y + n[i].y * edge * Math.sin(a), -h + edge * Math.cos(a)]); }
  const end = pos.length / 3;
  pos.push(c.x, c.y, -h - edge);
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    idx.push(0, 1 + i, 1 + j);
    for (let r = 0; r < rows - 1; r++) { const a = 1 + r * N, b = a + N; idx.push(a + i, b + i, b + j, a + i, b + j, a + j); }
    const l = 1 + (rows - 1) * N;
    if (back) idx.push(l + i, end, l + j);
  }
  return finish(pos, idx);
}

/** A soft bar bent round an outline: frames and rims. */
export function rim({ p, n }: Outline, width: number, depth: number, edge: number, round = 4): THREE.BufferGeometry {
  const profile: [number, number][] = [];
  const u = width / 2 - edge, z = depth / 2 - edge;
  ([[u, z, 0], [-u, z, 1], [-u, -z, 2], [u, -z, 3]] as const).forEach(([cu, cz, q]) => {
    for (let k = 0; k <= round; k++) { const a = (q + k / round) * (Math.PI / 2); profile.push([cu + edge * Math.cos(a), cz + edge * Math.sin(a)]); }
  });
  const N = p.length, K = profile.length, pos: number[] = [], idx: number[] = [];
  for (let i = 0; i < N; i++) for (const [a, b] of profile) pos.push(p[i].x + n[i].x * a, p[i].y + n[i].y * a, b);
  for (let i = 0; i < N; i++) for (let k = 0; k < K; k++) {
    const i2 = (i + 1) % N, k2 = (k + 1) % K;
    idx.push(i * K + k, i2 * K + k, i2 * K + k2, i * K + k, i2 * K + k2, i * K + k2);
  }
  return finish(pos, idx);
}

function finish(pos: number[], idx: number[]) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Which points are the same, told by `k` whole numbers each: gives every point the number of the first one like it, counted without gaps. */
function sameness(keys: Int32Array, k: number, count: number) {
  let size = 1024; while (size < count * 2) size *= 2;
  const table = new Int32Array(size).fill(-1), first: number[] = [], ids = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const o = i * k; let h = 17;
    for (let j = 0; j < k; j++) h = Math.imul(h ^ keys[o + j], 0x5bd1e995) ^ (h >>> 13);
    for (h = (h ^ (h >>> 15)) & (size - 1); ; h = (h + 1) & (size - 1)) {
      const id = table[h];
      if (id < 0) { table[h] = ids[i] = first.length; first.push(i); break; }
      const at = first[id] * k; let j = 0; while (j < k && keys[at + j] === keys[o + j]) j++;
      if (j === k) { ids[i] = id; break; }
    }
  }
  return { ids, first };
}

/** A flat shape given thickness and a soft bevel. Rounded over wherever the turn is soft, sharp where it is not. */
export function slab(shape: THREE.Shape, depth: number, bevel: number, curve = 20): THREE.BufferGeometry {
  const raw = new THREE.ExtrudeGeometry(shape, { depth: Math.max(0.001, depth - bevel * 2), bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelOffset: -bevel, bevelSegments: 3, curveSegments: curve });
  raw.translate(0, 0, -(depth - bevel * 2) / 2);
  const from = raw.getAttribute("position").array, count = from.length / 3, p = new Float32Array(count * 3), n = new Float32Array(count * 3), keys = new Int32Array(count * 6);
  raw.dispose();
  // Points that nearly touch become one point.
  for (let i = 0; i < count * 3; i++) keys[i] = from[i] * 1e4 + 0.5;
  const near = sameness(keys, 3, count);
  for (let i = 0; i < count; i++) { const o = near.first[near.ids[i]] * 3; p[i * 3] = from[o]; p[i * 3 + 1] = from[o + 1]; p[i * 3 + 2] = from[o + 2]; }
  // Every triangle's own direction, then for every corner the sum of the ones around it that turn less than 0.7 away.
  const faces = count / 3, face = new Float64Array(faces * 3);
  for (let f = 0; f < faces; f++) {
    const a = f * 9, b = a + 3, c = a + 6, ux = p[c] - p[b], uy = p[c + 1] - p[b + 1], uz = p[c + 2] - p[b + 2], vx = p[a] - p[b], vy = p[a + 1] - p[b + 1], vz = p[a + 2] - p[b + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.sqrt(x * x + y * y + z * z) || 1;
    face[f * 3] = x / l; face[f * 3 + 1] = y / l; face[f * 3 + 2] = z / l;
  }
  for (let i = 0; i < count * 3; i++) keys[i] = p[i] * (1 + 1e-10) * 100;
  const spot = sameness(keys, 3, count), start = new Uint32Array(spot.first.length + 1), here = new Uint32Array(count), soft = Math.cos(0.7), top = depth / 2 - 1e-4;
  for (let i = 0; i < count; i++) start[spot.ids[i] + 1]++;
  for (let i = 1; i < start.length; i++) start[i] += start[i - 1];
  const fill = start.slice(); for (let i = 0; i < count; i++) here[fill[spot.ids[i]]++] = (i / 3) | 0;
  for (let i = 0; i < count; i++) {
    const f = ((i / 3) | 0) * 3, fx = face[f], fy = face[f + 1], fz = face[f + 2], z = p[f * 3 + 2]; let x = 0, y = 0, w = 0;
    // The flat faces stay perfectly flat, or their long thin triangles would show as creases.
    if (Math.abs(z) >= top && p[f * 3 + 5] === z && p[f * 3 + 8] === z) w = Math.sign(z);
    else for (let k = start[spot.ids[i]], end = start[spot.ids[i] + 1]; k < end; k++) { const o = here[k] * 3; if (fx * face[o] + fy * face[o + 1] + fz * face[o + 2] > soft) { x += face[o]; y += face[o + 1]; w += face[o + 2]; } }
    const l = Math.sqrt(x * x + y * y + w * w) || 1; n[i * 3] = x / l; n[i * 3 + 1] = y / l; n[i * 3 + 2] = w / l;
  }
  // The same point facing the same way is kept once.
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) { keys[i * 6 + k] = p[i * 3 + k] * 1e4 + 0.5; keys[i * 6 + 3 + k] = n[i * 3 + k] * 1e4 + 0.5; }
  const last = sameness(keys, 6, count), kept = last.first.length, outP = new Float32Array(kept * 3), outN = new Float32Array(kept * 3);
  last.first.forEach((o, i) => { for (let k = 0; k < 3; k++) { outP[i * 3 + k] = p[o * 3 + k]; outN[i * 3 + k] = n[o * 3 + k]; } });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(outP, 3)); g.setAttribute("normal", new THREE.BufferAttribute(outN, 3));
  g.setIndex(new THREE.BufferAttribute(kept > 65535 ? last.ids : new Uint16Array(last.ids), 1));
  return g;
}

export const ball = (r: number, detail = 20) => { const g = new THREE.SphereGeometry(r, detail, Math.round(detail * 0.7)); g.deleteAttribute("uv"); return g; };

/** Colour a solid, so many parts can be one draw. */
export function paint(g: THREE.BufferGeometry, color: string | THREE.Color) {
  const c = new THREE.Color(color), count = g.getAttribute("position").count;
  const a = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute("color", new THREE.BufferAttribute(a, 3));
  return g;
}

export function join(parts: THREE.BufferGeometry[]) {
  parts.forEach((g) => g.deleteAttribute("uv"));
  const out = mergeGeometries(parts)!;
  parts.forEach((g) => g.dispose());
  return out;
}

/** Put a picture's coordinates on the front of a solid, cropped to fill it. */
export function faceUV(g: THREE.BufferGeometry, w: number, h: number) {
  const p = g.getAttribute("position"), uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) { uv[i * 2] = p.getX(i) / w + 0.5; uv[i * 2 + 1] = p.getY(i) / h + 0.5; }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return g;
}

/* ---------- Clay ---------- */

/** What a whole object shares: how far it has faded into the colour of the room. */
export interface Tint { color: { value: THREE.Color }; mix: { value: number } }
export const newTint = (): Tint => ({ color: { value: new THREE.Color() }, mix: { value: 0 } });

interface ClayOptions { color?: string; rough?: number; painted?: boolean; map?: THREE.Texture | null; tint: Tint; bend?: { value: number }; /** Bend comes from the instance attribute aBend instead. */ bendEach?: boolean; emit?: number }

/** Shadows on the clay: look at four corners, and only where they disagree (the soft edge) look closer. Far cheaper than the usual seventeen looks everywhere. */
const SHADOWS = THREE.ShaderChunk.shadowmap_pars_fragment.replace(/shadow = \([\s\S]*?\) \* \( 1\.0 \/ 17\.0 \);/, `
			#define peek(a, b) texture2DCompare( shadowMap, shadowCoord.xy + vec2( a, b ), shadowCoord.z )
			shadow = peek( dx0, dy0 ) + peek( dx1, dy0 ) + peek( dx0, dy1 ) + peek( dx1, dy1 );
			if ( shadow > 0.5 && shadow < 3.5 ) shadow = ( shadow + peek( 0.0, dy0 ) + peek( dx0, 0.0 ) + peek( dx1, 0.0 ) + peek( 0.0, dy1 ) + peek( dx2, dy2 ) + peek( dx3, dy2 ) + peek( dx2, dy3 ) + peek( dx3, dy3 ) + peek( 0.0, 0.0 ) ) / 13.0;
			else shadow *= 0.25;`);

export function clay({ color = "#ffffff", rough = 0.62, painted, map, tint, bend, bendEach, emit = 0 }: ClayOptions) {
  const m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0, vertexColors: painted ?? false, map: map ?? null });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uTint = tint.color;
    shader.uniforms.uMix = tint.mix;
    shader.uniforms.uBend = bend ?? { value: 0 };
    shader.uniforms.uEmit = { value: emit };
    if (bend || bendEach) {
      // Paper bends along its height; the normal turns with it.
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", bendEach ? "#include <common>\nattribute float aBend;\n#define uBend aBend" : "#include <common>\nuniform float uBend;")
        .replace("#include <beginnormal_vertex>", "float bs = position.y + 1.05; vec3 objectNormal = normalize(vec3(normal.x, normal.y - normal.z * uBend * bs * 2.0, normal.z + normal.y * uBend * bs * 2.0));")
        .replace("#include <begin_vertex>", "vec3 transformed = position; transformed.z += uBend * bs * bs; transformed.y -= uBend * uBend * bs * bs * bs * 0.5;");
    }
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <shadowmap_pars_fragment>", SHADOWS)
      .replace("#include <common>", "#include <common>\nuniform vec3 uTint; uniform float uMix; uniform float uEmit;")
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, uTint, uMix);")
      // A little light creeping round the edges, as on felt or soft clay.
      .replace("#include <opaque_fragment>", "float fz = pow(1.0 - saturate(dot(normalize(vViewPosition), normal)), 2.6);\noutgoingLight += diffuseColor.rgb * (fz * 0.34 + uEmit * (1.0 - uMix)) + fz * 0.03;\n#include <opaque_fragment>");
  };
  m.customProgramCacheKey = () => `clay${bendEach ? "-each" : bend ? "-bend" : ""}`;
  return m;
}

/* ---------- Light ---------- */

/** Three big soft lamps in a grey room, baked once into a tiny reflection map. */
export function studio(renderer: THREE.WebGLRenderer) {
  const room = new THREE.Scene();
  const box = new THREE.BoxGeometry(1, 1, 1);
  const wall = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.42, 0.4, 0.38), side: THREE.BackSide });
  const shell = new THREE.Mesh(box, wall); shell.scale.set(20, 14, 20); room.add(shell);
  const lamp = (x: number, y: number, z: number, w: number, h: number, power: number) => {
    const m = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: new THREE.Color(power, power * 0.97, power * 0.92) }));
    m.position.set(x, y, z); m.scale.set(w, h, 0.1); m.lookAt(0, 0, 0); room.add(m);
  };
  lamp(-6, 5, 6, 6, 5, 7);
  lamp(8, 3, 3, 3, 7, 3.4);
  lamp(0, 6.5, -4, 10, 3, 4);
  const gen = new THREE.PMREMGenerator(renderer);
  const target = gen.fromScene(room, 0.03);
  gen.dispose(); box.dispose();
  room.traverse((o) => { if (o instanceof THREE.Mesh) (o.material as THREE.Material).dispose(); });
  return target;
}

/** The baked light, kept so that the next drawing can have the very same texels without baking them again. */
let light: { data: Uint16Array; w: number; h: number } | null = null, keeping = false;
async function keepLight(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget) {
  const { width: w, height: h } = target, data = new Uint16Array(w * h * 4);
  try {
    await renderer.readRenderTargetPixelsAsync(target, 0, 0, w, h, data);
    // A card that was taken away in the meantime hands back nothing but noughts.
    if (!renderer.getContext().isContextLost() && data.some(Boolean)) light = { data, w, h };
  } catch { /* A card that cannot hand it back bakes it every time. */ }
  keeping = false;
}

/** The studio for a page with many drawings: baked by the first one, handed on to the rest. */
export function sharedStudio(renderer: THREE.WebGLRenderer): { texture: THREE.Texture; dispose(): void } {
  if (light) {
    const t = new THREE.DataTexture(light.data, light.w, light.h, THREE.RGBAFormat, THREE.HalfFloatType);
    t.mapping = THREE.CubeUVReflectionMapping; t.magFilter = t.minFilter = THREE.LinearFilter; t.colorSpace = THREE.LinearSRGBColorSpace; t.needsUpdate = true;
    return { texture: t, dispose: () => t.dispose() };
  }
  const target = studio(renderer);
  if (!keeping) { keeping = true; void keepLight(renderer, target); }
  return target;
}

/** A floor that is invisible except for shadow: tight where things touch it, softer with distance. */
export function softFloor(size: number, light: number) {
  const m = new THREE.ShadowMaterial({ transparent: true, depthWrite: false });
  const wide = { value: light };
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uWide = wide;
    shader.fragmentShader = shader.fragmentShader
      .replace("void main() {", `
uniform float uWide;
float soft(){
  vec3 c = vDirectionalShadowCoord[0].xyz / vDirectionalShadowCoord[0].w;
  if (c.x <= 0.0 || c.x >= 1.0 || c.y <= 0.0 || c.y >= 1.0) return 0.0;
  float spin = 6.2831 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float near = 0.0, hits = 0.0;
  for (int i = 0; i < 6; i++) {
    float a = float(i) * 2.399963 + spin, r = sqrt(float(i) / 5.0) * 0.05;
    float d = unpackRGBAToDepth(textureLod(directionalShadowMap[0], c.xy + vec2(cos(a), sin(a) * 1.5) * r, 0.0));
    if (d < c.z + 0.0009) { near += d; hits += 1.0; }
  }
  if (hits < 0.5) return 0.0;
  float spread = clamp((c.z - near / hits) * uWide, 0.0035, 0.05), sum = 0.0;
  for (int i = 0; i < 14; i++) {
    float a = float(i) * 2.399963 + spin, r = sqrt((float(i) + 0.5) / 14.0) * spread;
    sum += step(unpackRGBAToDepth(textureLod(directionalShadowMap[0], c.xy + vec2(cos(a), sin(a) * 1.5) * r, 0.0)), c.z + 0.0009);
  }
  // It thins out before the edge of what the light can see, so it never ends in a straight cut.
  vec2 rim = min(c.xy, 1.0 - c.xy);
  return sum / 14.0 * smoothstep(0.0, 0.09, min(rim.x, rim.y));
}
// Each block of four neighbouring pixels shares its samples: four times as many for the same work, and no grain.
float even(float s){
  vec2 at = floor(gl_FragCoord.xy), half2 = floor(at * 0.5);
  vec2 side = 0.5 - mod(at, 2.0);
  if (dFdx(half2.x) != 0.0) side.x = -side.x;
  if (dFdy(half2.y) != 0.0) side.y = -side.y;
  s += side.x * dFdx(s);
  return clamp(s + side.y * dFdy(s), 0.0, 1.0);
}
void main() {`)
      .replace("opacity * ( 1.0 - getShadowMask() )", "opacity * even(soft())");
  };
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size * 0.7), m);
  mesh.rotation.x = -Math.PI / 2;
  mesh.receiveShadow = true;
  return mesh;
}

/** Every different shader a scene needs to throw its shadows: the solid it is for, and the material that draws it. */
export function shadowPairs(scene: THREE.Object3D) {
  const turned = { [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide } as Record<THREE.Side, THREE.Side>;
  const pairs = new Map<string, { mesh: THREE.Mesh; depth: THREE.Material; own: boolean }>();
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || !o.castShadow) return;
    const m: THREE.Material = Array.isArray(o.material) ? o.material[0] : o.material, side = m.shadowSide ?? turned[m.side], own = o.customDepthMaterial;
    // A shadow takes over the picture of what throws it, and with a picture it is another shader.
    const { map = null, alphaMap = null, alphaTest } = m as THREE.MeshStandardMaterial;
    const key = `${own?.uuid ?? ""} ${side} ${o instanceof THREE.InstancedMesh ? (o.instanceColor ? 2 : 1) : 0} ${map ? 1 + map.channel : 0} ${alphaMap ? 1 : 0} ${alphaTest > 0 ? 1 : 0}`;
    if (pairs.has(key)) return;
    const depth = own ?? new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }); depth.side = side;
    Object.assign(depth, { map, alphaMap, alphaTest });
    pairs.set(key, { mesh: o, depth, own: Boolean(own) });
  });
  // Somewhere to pretend to draw to: three files a shader made for a picture apart from one made for the screen.
  return { pairs: [...pairs.values()], target: new THREE.WebGLRenderTarget(1, 1) };
}

/** The dark hush right under an object. */
let hush: THREE.Texture | null = null;
export function contact(w: number, d: number) {
  if (!hush) {
    const c = document.createElement("canvas"); c.width = c.height = 128;
    const g = c.getContext("2d")!;
    const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (let i = 0; i <= 10; i++) { const t = i / 10; r.addColorStop(t, `rgba(255,255,255,${(Math.pow(1 - t, 2.1)).toFixed(3)})`); }
    g.fillStyle = r; g.fillRect(0, 0, 128, 128);
    hush = new THREE.CanvasTexture(c);
  }
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ map: hush, transparent: true, depthWrite: false, toneMapped: false }));
  m.rotation.x = -Math.PI / 2;
  m.renderOrder = -1;
  return m;
}
export function dropHush() { hush?.dispose(); hush = null; }

export function freeAll(root: THREE.Object3D) {
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.geometry.dispose();
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) { (m as THREE.MeshStandardMaterial).map?.dispose(); m.dispose(); }
  });
}

/** Point a camera so `tall` by `across` metres fill the space left between `top` and `base` pixels. */
export function frameIn(camera: THREE.PerspectiveCamera, W: number, H: number, f: { top: number; base: number; tall: number; across: number; mid: number; pitch: number; turn: number; far?: number; left?: number }) {
  const room = H - f.top - f.base;
  const metres = Math.max((f.tall * H) / room, (f.across * H) / W);
  const dist = (metres / 2 / Math.tan((camera.fov * Math.PI) / 360)) * (f.far ?? 1);
  camera.position.set(Math.sin(f.turn) * Math.cos(f.pitch) * dist, f.mid + Math.sin(f.pitch) * dist, Math.cos(f.turn) * Math.cos(f.pitch) * dist);
  camera.lookAt(0, f.mid, 0);
  camera.aspect = W / H;
  camera.setViewOffset(W, H, -(f.left ?? 0), H / 2 - (f.top + room / 2), W, H);
  camera.updateMatrixWorld();
}
