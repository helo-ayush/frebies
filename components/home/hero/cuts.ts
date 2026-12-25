/** The holes in the white: the little room behind each one, and the white sheet itself, which is only ever drawn where something happens to it. */
import * as THREE from "three";
import { clay, type Tint } from "@/components/clay/kit";

/** Middle, size and corner radii (top left, top right, bottom right, bottom left), in metres on the white. */
export interface Cut { x: number; y: number; w: number; h: number; r: [number, number, number, number] }

const SEG = 14, COUNT = 4 * (SEG + 1);
/** How thick the white is. */
export const THICK = 0.56;

/** One room: a thick white cut edge, coloured walls that turn softly into the back. Reshaped in place, so it can grow. */
export function makeRoom(depth: number, colours: { wall: string; back: string; deep: string; glow: number }, tint: Tint) {
  const TURN = 12, white = new THREE.Color(1.14, 1.12, 1.1), wall = new THREE.Color(colours.wall), back = new THREE.Color(colours.back), deep = new THREE.Color(colours.deep);
  // Every row: how far down (d: where the colour begins, f: how round the turn into the back is), how far in, which way it faces (0 to the middle, 1 to the front), its colour.
  const rows: { z(d: number, f: number): number; in(f: number): number; face: number; shrink: number; c: THREE.Color }[] = [
    // A narrow collar under the white first, or a neighbour would show through as a thread of colour.
    { z: () => -0.022, in: () => -0.05, face: 1, shrink: 1, c: white }, { z: () => -0.02, in: () => 0, face: 0, shrink: 1, c: white },
    // The colour of the room shines up on the deep end of the white.
    { z: (d) => -0.02 - (d - 0.02) * 0.5, in: () => 0, face: 0, shrink: 1, c: white }, { z: (d) => -d, in: () => 0, face: 0, shrink: 1, c: white.clone().lerp(wall, 0.26) },
    { z: (d) => -d, in: () => 0, face: 0, shrink: 1, c: wall }, { z: (d, f) => -mixed(d, depth - f, 0.5), in: () => 0, face: 0, shrink: 1, c: wall.clone().lerp(deep, 0.4) }, { z: (_, f) => -(depth - f), in: () => 0, face: 0, shrink: 1, c: deep },
    ...Array.from({ length: TURN }, (_, i) => { const a = ((i + 1) / TURN) * Math.PI / 2; return { z: (_d: number, f: number) => -(depth - f) - f * Math.sin(a), in: (f: number) => f * (1 - Math.cos(a)), face: (i + 1) / TURN, shrink: 1, c: deep.clone().lerp(wall, (i + 1) / TURN) }; }),
    { z: () => -depth, in: (f) => f, face: 1, shrink: 0.66, c: wall.clone().lerp(back, 0.55) }, { z: () => -depth, in: (f) => f, face: 1, shrink: 0.33, c: back }, { z: () => -depth, in: (f) => f, face: 1, shrink: 0, c: back },
  ];
  const n = rows.length * COUNT, pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3), idx: number[] = [];
  rows.forEach((row, k) => { for (let i = 0; i < COUNT; i++) row.c.toArray(col, (k * COUNT + i) * 3); });
  for (let k = 0; k < rows.length - 1; k++) if (k !== 3) for (let i = 0; i < COUNT; i++) { const j = (i + 1) % COUNT, a = k * COUNT, b = a + COUNT; idx.push(a + i, a + j, b + i, a + j, b + j, b + i); }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute("normal", new THREE.BufferAttribute(nor, 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute("color", new THREE.BufferAttribute(col, 3)); g.setIndex(idx);
  const mesh = new THREE.Mesh(g, clay({ painted: true, tint, rough: 0.8, emit: colours.glow }));
  mesh.castShadow = mesh.receiveShadow = true; mesh.frustumCulled = false;
  return {
    mesh,
    /** `thick`: how much of the white cut edge there is, 0 to 1. */
    shape(c: Cut, thick = 1) {
      const [tl, tr, br, bl] = c.r, w = c.w / 2, h = c.h / 2, f = Math.min(0.5, depth * 0.4, Math.max(0.01, Math.min(tl, tr, br, bl) * 0.94)), d = 0.02 + (THICK - 0.02) * thick;
      mesh.position.set(c.x, c.y, 0);
      for (let q = 0; q < 4; q++) {
        const r = [bl, br, tr, tl][q], cx = q === 0 || q === 3 ? -w + r : w - r, cy = q < 2 ? -h + r : h - r;
        for (let s = 0; s <= SEG; s++) {
          const a = Math.PI + (q + s / SEG) * (Math.PI / 2), nx = Math.cos(a), ny = Math.sin(a), px = cx + nx * r, py = cy + ny * r, i = q * (SEG + 1) + s;
          rows.forEach((row, k) => {
            const o = (k * COUNT + i) * 3, inward = row.in(f), t = row.face * Math.PI / 2;
            pos[o] = (px - nx * inward) * row.shrink; pos[o + 1] = (py - ny * inward) * row.shrink; pos[o + 2] = row.z(d, f);
            nor[o] = -nx * Math.cos(t); nor[o + 1] = -ny * Math.cos(t); nor[o + 2] = Math.sin(t);
          });
        }
      }
      g.getAttribute("position").needsUpdate = g.getAttribute("normal").needsUpdate = true;
    },
  };
}
const mixed = (a: number, b: number, t: number) => a + (b - a) * t;

const SHAPES = /* glsl */`
uniform vec4 uCut[HOLES]; uniform vec4 uRound[HOLES];
varying vec2 vAt;
/** How far this point of the white is from a hole, below nought inside it, and which way leads away from it. */
vec3 gap(vec2 p, vec2 b, vec4 r) {
  r.xy = p.x > 0.0 ? r.xy : r.zw; r.x = p.y > 0.0 ? r.x : r.y; vec2 q = abs(p) - b + r.x, o = max(q, 0.0), s = vec2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0); float l = length(o);
  return vec3(min(max(q.x, q.y), 0.0) + l - r.x, s * (l > 0.0 ? o / l : q.x > q.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0)));
}
`;
const AT = "varying vec2 vAt; varying vec2 vLamp; uniform mat4 uLampAt; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vAt = w.xy; vec4 l = uLampAt * w; vLamp = l.xy / l.w; gl_Position = projectionMatrix * viewMatrix * w; }";

/** The soft shadows on the white: see shade.ts. */
export interface Hush { near: THREE.Texture; far: THREE.Texture; at: THREE.Matrix4 }

/**
 * The white itself. One sheet hides everything behind it except through the holes and draws nothing. The other lies on
 * it and draws only the thick soft lips of the holes and the shadows of whatever leans out, so the rest stays the page.
 */
export function makeWhite(tones: string[], hush: Hush) {
  const count = tones.length, cuts = { value: tones.map(() => new THREE.Vector4()) }, rounds = { value: tones.map(() => new THREE.Vector4()) }, lips = { value: tones.map(() => 1) };
  const light = { value: new THREE.Vector3(-0.3, 0.5, 0.8) }, plane = new THREE.PlaneGeometry(1, 1), lampAt = { value: hush.at };
  const mask = new THREE.Mesh(plane, new THREE.ShaderMaterial({
    colorWrite: false, defines: { HOLES: count }, uniforms: { uCut: cuts, uRound: rounds, uLampAt: lampAt }, vertexShader: AT,
    fragmentShader: `${SHAPES} void main() { float d = 1e3; for (int i = 0; i < HOLES; i++) d = min(d, gap(vAt - uCut[i].xy, uCut[i].zw * 0.5, uRound[i]).x); if (d < 0.012) discard; gl_FragColor = vec4(1.0); }`,
  }));
  mask.renderOrder = -10; mask.frustumCulled = false;

  const over = new THREE.Mesh(plane, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false, defines: { HOLES: count },
    uniforms: { uCut: cuts, uRound: rounds, uLip: lips, uLight: light, uLampAt: lampAt, uNear: { value: hush.near }, uFar: { value: hush.far }, uTone: { value: tones.map((c) => new THREE.Color(c).convertLinearToSRGB()) } },
    vertexShader: AT,
    fragmentShader: `varying vec2 vLamp; uniform float uLip[HOLES]; uniform vec3 uTone[HOLES]; uniform vec3 uLight; uniform sampler2D uNear, uFar; ${SHAPES}
const float WIDE = 0.44, ROLL = 0.30;
// Tight and full where a thing touches the white, wide and faint the further it stands off it.
float shade() {
  if (vLamp.x <= 0.0 || vLamp.x >= 1.0 || vLamp.y <= 0.0 || vLamp.y >= 1.0) return 0.0;
  vec2 n = texture2D(uNear, vLamp).rg, f = texture2D(uFar, vLamp).rg; float high = f.g / max(f.r, 0.004) * 4.0;
  return mix(n.r, f.r, smoothstep(0.0, 1.1, high) * 0.86 + 0.14) * mix(1.0, 0.66, clamp(high * 0.7, 0.0, 1.0));
}
void main() {
  vec3 page = vec3(0.9922, 0.9882, 0.9882), dark = vec3(0.915, 0.872, 0.845), ink = vec3(0.66, 0.40, 0.25), c = page; float d = 1e3, lip = 0.0;
  for (int i = 0; i < HOLES; i++) {
    vec3 g = gap(vAt - uCut[i].xy, uCut[i].zw * 0.5, uRound[i]); d = min(d, g.x);
    if (g.x < WIDE && uLip[i] > 0.0) {
      // Pressed out of thick clay, the edge swells a little and then rolls over into the hole.
      float t = max(g.x, 0.0) / WIDE, a = 1.0 - clamp(t / ROLL, 0.0, 1.0), b = clamp((t - ROLL) / (1.0 - ROLL), 0.0, 1.0), lean = 0.5 * sin(3.14159 * sqrt(b)) * (1.0 - b) - 1.15 * pow(a, 1.5);
      float lit = dot(vec3(g.yz * sin(lean), cos(lean)), uLight) / uLight.z;
      vec3 q = lit < 1.0 ? mix(page, dark, min(1.0, (1.0 - lit) * 0.92)) : mix(page, vec3(1.0), min(1.0, (lit - 1.0) * 3.0));
      // The colour of the room shines on the roll.
      q = mix(q, uTone[i], 0.1 * a * a);
      c += (q - page) * uLip[i]; lip = 1.0;
    }
  }
  float thin = max(fwidth(d), 1e-5); if (d < -thin) discard;
  float s = shade() * 0.42;
  gl_FragColor = vec4(mix(ink, mix(c, ink, s), lip), mix(s, 1.0, lip) * smoothstep(-thin * 0.5, thin * 0.5, d));
}`,
  }));
  over.position.z = 0.004; over.frustumCulled = false; over.renderOrder = 5;
  return {
    mask, over, light,
    /** `lip`: how much of the soft edge there is, 0 to 1. */
    set(i: number, c: Cut, lip = 1) { cuts.value[i].set(c.x, c.y, c.w, c.h); rounds.value[i].set(c.r[1], c.r[2], c.r[0], c.r[3]); lips.value[i] = lip; },
    fill(w: number, h: number) { mask.scale.set(w, h, 1); over.scale.set(w, h, 1); },
  };
}
