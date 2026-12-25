import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { DAY, DAYFIELD, FULL, GROUND_FRAG, GROUND_VERT, KNOB_VERT, SHEET_FRAG, SHEET_VERT, SOLID_FRAG } from "./glsl";
import { Sheets, Spring, TAU, clamp, ease, mix, pictureTexture, shiftLens, turned } from "./kit";
import type { Rect } from "./plan";

/* One canvas behind all five cards. Each card is its own small set, drawn only in its own rectangle. */
const PX = 100;
const EYE = 12;
export type Card = "fit" | "convert" | "crop" | "pdf" | "upscale";

const FULL_RECT: Rect = { x0: 0, y0: 0, x1: 1, y1: 1 };
const GREEN = new THREE.Color().setRGB(0.075, 0.250, 0.192, THREE.LinearSRGBColorSpace), CORAL = new THREE.Color().setRGB(0.949, 0.325, 0.165, THREE.LinearSRGBColorSpace), CREAM = new THREE.Color().setRGB(0.965, 0.900, 0.790, THREE.LinearSRGBColorSpace);
const v = new THREE.Vector3(), q = new THREE.Quaternion(), q2 = new THREE.Quaternion(), e = new THREE.Euler(), Z = new THREE.Vector3(0, 0, 1), Y = new THREE.Vector3(0, 1, 0);

abstract class Set {
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(30, 1, 0.5, 40);
  w = 2.3; h = 1.8; left = 0; top = 0; on = false; unit = PX;
  enter = new Spring(0, 30, 6.4);
  px = new Spring(0, 60, 13); py = new Spring(0, 60, 13); near = new Spring(0, 60, 14);
  floor = -0.9;
  spots = Array.from({ length: 6 }, () => new THREE.Vector4()); turns = Array.from({ length: 6 }, () => new THREE.Vector4(1, 0, 0, 0));
  protected junk: { dispose(): void }[] = [];
  protected key = { value: new THREE.Vector3(-0.5, 0.62, 0.6).normalize() };
  protected ground: THREE.Mesh;
  protected wide = { value: 9 };
  constructor(tint = new THREE.Vector3(0.18, 0.12, 0.09)) {
    const g = new THREE.PlaneGeometry(14, 6).rotateX(-Math.PI / 2); const m = new THREE.ShaderMaterial({ vertexShader: GROUND_VERT, fragmentShader: GROUND_FRAG, transparent: true, depthWrite: false, uniforms: { uSpot: { value: this.spots }, uSpotTurn: { value: this.turns }, uTint: { value: tint }, uWide: this.wide } });
    this.ground = new THREE.Mesh(g, m); this.ground.renderOrder = -1; this.scene.add(this.ground); this.junk.push(g, m);
  }
  protected sheets(count: number, before: THREE.Texture, after: THREE.Texture, back: THREE.Texture, blocks = 0, round = 0.035) {
    const s = new Sheets(count);
    const u = { uBefore: { value: before }, uAfter: { value: after }, uBack: { value: back }, uCut: { value: -1 }, uCutOn: { value: 0 }, uBlocks: { value: blocks }, uSheet: { value: 0.05 }, uShelf: { value: -99 }, uRound: { value: round }, uKey: this.key };
    const m = new THREE.ShaderMaterial({ vertexShader: SHEET_VERT, fragmentShader: SHEET_FRAG, uniforms: u });
    const mesh = new THREE.Mesh(s.geometry, m); mesh.frustumCulled = false; this.scene.add(mesh); this.junk.push(s.geometry, m);
    return { s, u };
  }
  protected solid(geometry: THREE.BufferGeometry, color: THREE.Color, shine = 1, label?: { map: THREE.Texture; box: THREE.Vector4 }) {
    const m = new THREE.ShaderMaterial({ vertexShader: KNOB_VERT, fragmentShader: SOLID_FRAG, uniforms: { uKey: this.key, uColor: { value: color }, uShine: { value: shine }, uFloor2: { value: -99 }, uLabel: { value: label?.map ?? null }, uLabelBox: { value: label?.box ?? new THREE.Vector4() } } });
    const mesh = new THREE.Mesh(geometry, m); this.scene.add(mesh); this.junk.push(geometry, m); return mesh;
  }
  protected shade(i: number, x: number, z: number, hw: number, hd: number, yaw: number, lift: number, strength: number) { this.spots[i].set(x, z, hw, hd); this.turns[i].set(Math.cos(yaw), Math.sin(yaw), Math.max(0, lift), strength); }
  base(dt: number) { this.enter.step(dt); this.px.step(dt); this.py.step(dt); this.near.step(dt); }
  get busy() { return this.enter.busy || this.px.busy || this.py.busy || this.near.busy; }
  abstract step(dt: number, time: number): void;
  abstract pose(time: number): void;
  resize() { this.floor = -this.h / 2 + 0.34; this.wide.value = this.w / 2; }
  dispose() { this.junk.forEach((x) => x.dispose()); }
}

const LIMITS = [20, 50, 100];
const HOMES = [0.86, 1.50, 2.34];
const SCALE = [0.54, 0.71, 0.92];

/** A plank on a ball: the picture on one end, the limit on the other. It levels out when the file fits. */
class Balance extends Set {
  tilt = new Spring(0.2, 34, 3.6);
  lift = new Spring(0, 70, 7);
  thick = new Spring(0.7, 150, 14);
  bytes = 193000; first = 193000; limit = -1;
  img = 1.5;
  hops = LIMITS.map(() => new Spring(0, 30, 9.5));
  size = 1;
  footTop = 400;
  private print: ReturnType<Balance["sheets"]>;
  private plank: THREE.Mesh; private ball: THREE.Mesh; private weights: THREE.Mesh[];
  private day: THREE.ShaderMaterial;
  private small = new THREE.WebGLRenderTarget(96, 80, { depthBuffer: false });
  back = new THREE.Scene();
  constructor(tex: THREE.Texture, font: string, renderer: THREE.WebGLRenderer) {
    super(new THREE.Vector3(0.26, 0.10, 0.05));
    const quad = new THREE.PlaneGeometry(2, 2);
    this.day = new THREE.ShaderMaterial({ vertexShader: FULL, fragmentShader: DAY, depthTest: false, depthWrite: false, uniforms: { uField: { value: this.small.texture }, uTime: { value: 0 }, uSize: { value: new THREE.Vector2(6, 5) }, uPointer: { value: new THREE.Vector2(-9, -9) }, uDpr: { value: Math.min(typeof window === "undefined" ? 1 : window.devicePixelRatio || 1, 1.5) }, uGround: { value: 2 } } });
    const sky = new THREE.Mesh(quad, this.day); sky.frustumCulled = false; sky.renderOrder = -5; this.scene.add(sky);
    const field = new THREE.ShaderMaterial({ vertexShader: FULL, fragmentShader: DAYFIELD, depthTest: false, depthWrite: false, uniforms: this.day.uniforms }); const low = new THREE.Mesh(quad, field); low.frustumCulled = false; this.back.add(low); this.junk.push(quad, this.day, field, this.small);
    this.print = this.sheets(1, tex, tex, tex, 0, 0.04);
    this.plank = this.solid(new RoundedBoxGeometry(5.7, 0.19, 1.05, 5, 0.09), CREAM, 0.9);
    this.ball = this.solid(new THREE.SphereGeometry(0.5, 48, 32), GREEN, 1.1);
    const body: [number, number][] = [[0, 0], [0.42, 0], [0.50, 0.03], [0.53, 0.10], [0.53, 0.52], [0.50, 0.62], [0.40, 0.69], [0.22, 0.73], [0.14, 0.79], [0.15, 0.85], [0.21, 0.91], [0.23, 0.99], [0.19, 1.07], [0.09, 1.11], [0, 1.115]];
    this.weights = LIMITS.map((n) => {
      const c = document.createElement("canvas"); c.width = 256; c.height = 160; const d = c.getContext("2d")!; d.fillStyle = "#000"; d.fillRect(0, 0, 256, 160); d.fillStyle = "#fff"; d.textAlign = "center"; d.font = `400 104px ${font}`; d.letterSpacing = "-4px"; d.fillText(String(n), 126, 92); d.font = `500 42px ${font}`; d.letterSpacing = "0px"; d.fillText("KB", 128, 142);
      const map = pictureTexture(renderer, c); this.junk.push(map);
      return this.solid(turned(body), GREEN, 1.1, { map, box: new THREE.Vector4(0, 0.315, 0.40, 0.25) });
    });
  }
  picture(tex: THREE.Texture, ratio: number) { this.print.u.uBefore.value = tex; this.print.u.uAfter.value = tex; this.img = ratio; }
  put(limit: number) { this.limit = limit; this.hops.forEach((h, i) => { h.t = i === limit ? 1 : 0; }); }
  resize() { this.wide.value = 99; this.size = clamp(this.w / 6.5, 0.52, 1.04); this.floor = this.h / 2 - this.footTop / PX + 0.32; this.day.uniforms.uSize.value.set(this.w, this.h); this.day.uniforms.uGround.value = this.floor + this.h / 2; }
  step(dt: number) {
    const has = this.limit >= 0 && this.hops[this.limit].x > 0.86; const r = has ? Math.log2(this.bytes / (LIMITS[this.limit] * 1000)) : 9;
    const lean = this.near.x * clamp(this.px.x / 2.6, -1, 1) * -0.035;
    this.tilt.t = (r > 0 ? Math.min(0.19, 0.05 + r * 0.12) : Math.max(-0.05, r * 0.1)) + lean;
    const before = this.tilt.v; this.tilt.step(dt); if (this.tilt.v < before - 0.02) this.lift.v += (before - this.tilt.v) * 1.1;
    this.lift.t = 0; this.lift.step(dt); if (this.lift.x < 0) { this.lift.x = 0; this.lift.v *= -0.25; }
    const w = this.bytes / this.first; this.thick.t = 0.70 * Math.max(0.07, Math.pow(Math.min(1.4, w), 0.86)); this.thick.step(dt);
    this.hops.forEach((h, i) => { const was = h.x; h.step(dt); if (was < 0.92 && h.x >= 0.92 && h.t === 1) this.tilt.v -= 0.75 * SCALE[i]; });
  }
  get busy() { return super.busy || this.tilt.busy || this.lift.busy || this.thick.busy || this.hops.some((h) => h.busy); }
  bake(r: THREE.WebGLRenderer) { r.setRenderTarget(this.small); r.render(this.back, this.camera); r.setRenderTarget(null); }
  weightAt(x: number, y: number) {
    return this.weights.findIndex((m, i) => { const s = m.scale.x, p = v.copy(m.position); p.y += 0.5 * s; const eye = this.camera.position, k = EYE / (EYE - p.z); const px = eye.x + (p.x - eye.x) * k, py = eye.y + (p.y - eye.y) * k; return i !== this.limit && Math.abs(px - x) < 0.60 * s && Math.abs(py - y) < 0.64 * s; });
  }
  kick(x: number) { this.tilt.v += x < 0 ? 0.9 : -0.9; }
  pose(time: number) {
    const S = this.size, k = clamp(this.enter.x, 0, 1.2), F = this.floor, tilt = this.tilt.x, z = -0.35;
    this.ground.position.y = F; this.day.uniforms.uTime.value = time; this.day.uniforms.uPointer.value.set(this.px.x + this.w / 2, this.py.x + this.h / 2);
    const R = 0.5 * S; this.ball.position.set(0, F + R, z); this.ball.scale.setScalar(S); this.ball.rotation.z = tilt * 2;
    const drop = (1 - Math.min(1, k)) * 0.5; const base = v.set(-tilt * R * 1.2, F + R * 2 + drop, z).clone(); q.setFromAxisAngle(Z, tilt);
    const on = (x: number, y: number) => v.set(x, y, 0).applyQuaternion(q).add(base);
    this.plank.position.copy(on(0, 0.085 * S)); this.plank.quaternion.copy(q); this.plank.scale.setScalar(S);
    const maxW = 2.16 * S, maxH = 1.44 * S; const w = Math.min(maxW, maxH * this.img), h = w / this.img; const x = -1.62 * S;
    const yaw = 0.42 + this.near.x * clamp(this.px.x / 6, -0.5, 0.5) * 0.3 + (1 - Math.min(1, k)) * 0.8; const p = on(x, 0.17 * S + h / 2 + this.lift.x + (1 - Math.min(1, k)) * 2.4).clone();
    q2.setFromAxisAngle(Y, yaw).premultiply(q); this.print.s.put(0, p, q2, w, h, this.thick.x * S, FULL_RECT); this.print.s.flush();
    this.hops.forEach((hop, i) => {
      const t = clamp(hop.x, 0, 1), m = this.weights[i], s = S * SCALE[i]; const top = on(2.0 * S, 0.17 * S).clone(); const home = v.set(HOMES[i] * S, F, 0.95 * S);
      const x2 = mix(home.x, top.x, t), y2 = mix(home.y, top.y, ease(0, 1, t)) + Math.sin(t * Math.PI) * 0.9 * S, z2 = mix(home.z, top.z, t);
      m.position.set(x2, y2, z2); m.quaternion.setFromAxisAngle(Z, tilt * t + Math.sin(t * Math.PI) * -0.25); m.scale.setScalar(s);
      this.shade(3 + i, x2, z2, 0.34 * s, 0.34 * s, 0, Math.max(0, y2 - F) * 0.5, 0.62 * (1 - ease(0.0, 1.6, y2 - F)));
    });
    const under = (this.plank.position.y - F) * 0.3; this.shade(0, 0, z, 0.16 * S, 0.16 * S, 0, 0, 0.62); this.shade(1, 0.1, z, 2.7 * S, 0.34 * S, 0, under, 0.40);
    this.shade(2, -2.3 * S, z, 0.5 * S, 0.34 * S, 0, 0.15, 0.36 * ease(0.02, 0.2, tilt));
    [this.plank, this.ball, ...this.weights].forEach((m) => { (m.material as THREE.ShaderMaterial).uniforms.uFloor2.value = F; });
    shiftLens(this.camera, this.w, this.h, this.near.x * this.px.x * 0.12, F + 1.9 + this.near.x * this.py.x * 0.12, EYE);
  }
}

/** Three sleeves of paper, each as thick as that format of the same picture really is. */
class Formats extends Set {
  bytes = [0, 0, 0];
  up = [0, 1, 2].map(() => new Spring(0, 120, 11)); fat = [0, 1, 2].map(() => new Spring(0.04, 80, 13));
  private s: ReturnType<Formats["sheets"]>;
  constructor(atlas: THREE.Texture) { super(); this.s = this.sheets(3, atlas, atlas, atlas, 0, 0.03); }
  step(dt: number) {
    const most = Math.max(...this.bytes, 1); const at = this.near.x > 0.3 ? this.px.x : 9;
    const nearest = [-0.62, 0.08, 0.62].reduce((best, x, i, all) => (Math.abs(x - at) < Math.abs(all[best] - at) ? i : best), 0);
    this.up.forEach((s, i) => { s.t = at < 5 && i === nearest ? 1 : 0; s.step(dt); }); this.fat.forEach((s, i) => { s.t = Math.max(0.035, (this.bytes[i] / most) * 0.70); s.step(dt); });
  }
  get busy() { return super.busy || [...this.up, ...this.fat].some((s) => s.busy); }
  pose() {
    const k = Math.min(1.15, this.enter.x), F = this.floor; this.ground.position.y = F; const lean = this.near.x * clamp(this.px.x, -1.2, 1.2); const yaw = 0.62 + lean * 0.14;
    const n = v.set(Math.sin(yaw), 0, Math.cos(yaw)).clone(); let along = -1.0; const side = 0.92;
    [0, 1, 2].forEach((i) => {
      const f = this.fat[i].x; along += f / 2; const lift = this.up[i].x * 0.13 + (1 - Math.min(1, k)) * (0.5 + i * 0.35); q.setFromEuler(e.set(-this.up[i].x * 0.05, yaw, 0, "YXZ"));
      const x = n.x * along + (i - 1) * 0.27 + 0.06, z = n.z * along - 0.3;
      v.set(x, F + side / 2 + lift, z); this.s.s.put(i, v, q, side, side, f, { x0: i / 3, y0: 0, x1: (i + 1) / 3, y1: 1 }); this.shade(i, x, z, side / 2, f / 2, yaw, lift, 0.5 * Math.min(1, k)); along += f / 2 + 0.26 + this.near.x * 0.05;
    });
    this.s.s.flush(); shiftLens(this.camera, this.w, this.h, lean * 0.25, F + 1.55 + this.near.x * this.py.x * 0.2, 9);
  }
}

/** A window of the picture that stands proud of the rest and follows the cursor. */
class Window extends Set {
  u = new Spring(0.36, 90, 12); y = new Spring(0.58, 90, 12); up = new Spring(0.5, 90, 11);
  private s: ReturnType<Window["sheets"]>;
  constructor(tex: THREE.Texture, back: THREE.Texture) { super(); this.s = this.sheets(5, tex, tex, back, 0, 0.022); }
  step(dt: number) { const n = this.near.x; this.u.t = mix(0.36, clamp(this.px.x / 1.75 + 0.5, 0.23, 0.77), n); this.y.t = mix(0.60, clamp(0.5 - this.py.x / 1.2, 0.29, 0.71), n); this.up.t = 0.6 + n * 0.4; this.u.step(dt); this.y.step(dt); this.up.step(dt); }
  get busy() { return super.busy || this.u.busy || this.y.busy; }
  pose() {
    const k = Math.min(1.1, this.enter.x), F = this.floor; this.ground.position.y = F; const W = 1.78, H = 1.19; const lean = this.near.x * clamp(this.px.x, -1.2, 1.2);
    const yaw = 0.40 + lean * 0.10 + (1 - Math.min(1, k)) * 0.9; q.setFromEuler(e.set(-0.03, yaw, 0, "YXZ")); const c = v.set(0, F + H / 2 + 0.10 + (1 - Math.min(1, k)) * 0.6, -0.35).clone();
    const a = { x0: this.u.x - 0.21, x1: this.u.x + 0.21, y0: this.y.x - 0.27, y1: this.y.x + 0.27 };
    const G = 0.045 + 0.02 * this.up.x; const put = (i: number, r: Rect, ox: number, oy: number, z: number, t: number, dim: number) => { v.set(((r.x0 + r.x1) / 2 - 0.5) * W + ox, (0.5 - (r.y0 + r.y1) / 2) * H + oy, z).applyQuaternion(q).add(c); this.s.s.put(i, v, q, (r.x1 - r.x0) * W, (r.y1 - r.y0) * H, t, r, dim, 1, 0, 0); };
    put(0, a, 0, 0, 0.10 + this.up.x * 0.20, 0.24, 1.04); put(1, { x0: 0, y0: 0, x1: 1, y1: a.y0 }, 0, G, 0, 0.12, 0.40); put(2, { x0: 0, y0: a.y1, x1: 1, y1: 1 }, 0, -G, 0, 0.12, 0.40); put(3, { x0: 0, y0: a.y0, x1: a.x0, y1: a.y1 }, -G, 0, 0, 0.12, 0.40); put(4, { x0: a.x1, y0: a.y0, x1: 1, y1: a.y1 }, G + 0.10 + this.up.x * 0.05, 0, 0, 0.12, 0.40);
    this.s.s.flush(); this.shade(0, 0, -0.35, W / 2, 0.08, yaw, 0.05, 0.5 * Math.min(1, k)); shiftLens(this.camera, this.w, this.h, lean * 0.2, F + 1.5, 9);
  }
}

/** Pages held at the foot, opened like a hand of cards. */
class Pages extends Set {
  open = [0, 1, 2, 3].map(() => new Spring(0, 70, 9.5));
  private s: ReturnType<Pages["sheets"]>;
  constructor(atlas: THREE.Texture) { super(); this.s = this.sheets(4, atlas, atlas, atlas, 0, 0.02); }
  step(dt: number) { const n = this.near.x, at = clamp(this.px.x / 1.2, -1, 1); const wide = 0.16 + n * 0.10; this.open.forEach((s, i) => { s.t = (1.5 - i) * wide - n * at * 0.10; s.k = 70 - i * 9; s.step(dt); }); }
  get busy() { return super.busy || this.open.some((s) => s.busy); }
  pose() {
    const k = Math.min(1.1, this.enter.x), F = this.floor; this.ground.position.y = F; const W = 0.94, H = 1.30; const lean = this.near.x * clamp(this.px.x, -1.2, 1.2); const yaw = 0.24 + lean * 0.12;
    [3, 2, 1, 0].forEach((i, order) => {
      const a = this.open[i].x * Math.min(1, k); q.setFromEuler(e.set(-0.05, yaw, a, "YXZ")); v.set(0, H / 2 + 0.20, (3 - i) * 0.0 + (3 - order) * 0).applyQuaternion(q); const z = i * 0.085 - 0.25;
      v.x += Math.sin(yaw) * z; v.z += Math.cos(yaw) * z; v.y += F - 0.14 + (1 - Math.min(1, k)) * 0.5; this.s.s.put(i, v, q, W, H, 0.05, { x0: i / 4, y0: 0, x1: (i + 1) / 4, y1: 1 });
    });
    this.s.s.flush(); this.shade(0, 0, -0.12, 0.40, 0.20, yaw, 0.04, 0.5 * Math.min(1, k)); shiftLens(this.camera, this.w, this.h, lean * 0.2, F + 1.5, 9);
  }
}

const COLS = 18, ROWS = 12;
/** A picture of coarse colour blocks standing in relief. Where the cursor is they sink and join into the full picture. */
class Blocks extends Set {
  sharp = Array.from({ length: COLS * ROWS }, () => new Spring(0, 60, 9));
  private s: ReturnType<Blocks["sheets"]>;
  constructor(tex: THREE.Texture, small: THREE.Texture, private tall: Float32Array) { super(); this.s = this.sheets(COLS * ROWS, small, tex, tex, 1, 0.012); }
  step(dt: number) {
    const n = this.near.x, cx = mix(-0.46, this.px.x, n), cy = mix(-0.10, this.py.x - this.floor - 0.72, n);
    this.sharp.forEach((s, i) => { const x = ((i % COLS) + 0.5) / COLS * 1.92 - 0.96, y = 0.64 - (Math.floor(i / COLS) + 0.5) / ROWS * 1.28; const d = Math.hypot(x - cx, (y - cy) * 0.92); s.t = 1 - ease(0.56, 0.98, d); s.step(dt); });
  }
  get busy() { return super.busy || this.sharp.some((s) => s.busy); }
  pose() {
    const k = Math.min(1.1, this.enter.x), F = this.floor; this.ground.position.y = F; const W = 1.92, H = 1.28; const lean = this.near.x * clamp(this.px.x, -1.2, 1.2); const yaw = -0.40 + lean * 0.10; q.setFromEuler(e.set(-0.03, yaw, 0, "YXZ")); const c = v.set(0, F + H / 2 + 0.05, -0.35).clone();
    this.sharp.forEach((s, i) => {
      const col = i % COLS, row = Math.floor(i / COLS), rough = clamp(1 - s.x), d = ease(0.35, 0.8, 1 - rough); const x = (col + 0.5) / COLS, y = (row + 0.5) / ROWS; const depth = 0.12 + rough * (0.05 + this.tall[i] * 0.40); const away = (1 - Math.min(1, k)) * (0.2 + this.tall[i] * 1.6);
      v.set((x - 0.5) * W, (0.5 - y) * H, depth / 2 + away).applyQuaternion(q).add(c); this.s.s.put(i, v, q, W / COLS + 0.004, H / ROWS + 0.004, depth, { x0: col / COLS, y0: row / ROWS, x1: (col + 1) / COLS, y1: (row + 1) / ROWS }, 1, d);
    });
    this.s.s.flush(); this.shade(0, 0.05, -0.25, W / 2, 0.14, yaw, 0.02, 0.5 * Math.min(1, k)); shiftLens(this.camera, this.w, this.h, lean * 0.2, F + 1.5, 9);
  }
}

export class Bench {
  private renderer: THREE.WebGLRenderer;
  private sets = {} as Record<Card, Set>;
  private fit!: Balance; private formats!: Formats;
  private trash: { dispose(): void }[] = [];
  private own: THREE.Texture | null = null;
  private raf = 0; private last = 0; private tick = 0; private time = 20; private until = 0; private seen = false; private share = 0; private gone = false; private H = 1;
  private look?: IntersectionObserver; private size?: ResizeObserver; private font: string;
  private onMove = (ev: PointerEvent) => this.point(ev);
  private onScroll = () => { if (this.seen) { this.place(); this.wake(); } };

  constructor(private grid: HTMLElement, host: HTMLElement, private els: Record<Card, HTMLElement>, private calm: boolean) {
    this.font = getComputedStyle(host).getPropertyValue("--font-host") || "sans-serif";
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, premultipliedAlpha: true }); r.autoClear = false; r.outputColorSpace = THREE.LinearSRGBColorSpace; r.setClearColor(0, 0); host.appendChild(r.domElement);
  }

  /** Built one small piece at a time, with a breath between them, so a visitor who is already scrolling never feels it. */
  async build(picture: ImageBitmap) {
    const r = this.renderer, font = this.font; const breath = () => new Promise<void>((ok) => { if ("requestIdleCallback" in window) requestIdleCallback(() => ok(), { timeout: 240 }); else setTimeout(ok, 30); });
    await breath(); if (this.gone) return;
    const tex = pictureTexture(r, picture), ratio = picture.width / picture.height;
    const small = document.createElement("canvas"); small.width = COLS; small.height = ROWS; const c = small.getContext("2d")!; c.imageSmoothingQuality = "high"; const half = document.createElement("canvas"); half.width = COLS * 8; half.height = ROWS * 8; const hc = half.getContext("2d")!; hc.imageSmoothingQuality = "high"; hc.drawImage(picture, 0, 0, half.width, half.height); c.drawImage(half, 0, 0, COLS, ROWS); const dots = c.getImageData(0, 0, COLS, ROWS).data, tall = Float32Array.from({ length: COLS * ROWS }, (_, i) => (dots[i * 4] * 0.35 + dots[i * 4 + 1] * 0.45 + dots[i * 4 + 2] * 0.2) / 255);
    const coarse = new THREE.CanvasTexture(small); coarse.flipY = false; coarse.generateMipmaps = false; coarse.minFilter = coarse.magFilter = THREE.NearestFilter;
    this.trash.push(tex, coarse); await breath(); if (this.gone) return;
    const labels = pictureTexture(r, sleeves(font)); this.trash.push(labels); await breath(); if (this.gone) return;
    const pages = pictureTexture(r, leaves(picture, font)); this.trash.push(pages); await breath(); if (this.gone) return;
    const add: [Card, () => Set][] = [["fit", () => { this.fit = new Balance(tex, font, r); this.fit.img = ratio; return this.fit; }], ["convert", () => (this.formats = new Formats(labels))], ["crop", () => new Window(tex, labels)], ["pdf", () => new Pages(pages)], ["upscale", () => new Blocks(tex, coarse, tall)]];
    for (const [name, make] of add) {
      const s = make(); this.sets[name] = s; if (this.calm) s.enter.set(1);
      await r.compileAsync(s.scene, s.camera).catch(() => undefined); if (s === this.fit) await r.compileAsync(this.fit.back, s.camera).catch(() => undefined);
      await breath(); if (this.gone) return;
      if (s === this.fit) this.fit.bake(r); s.pose(this.time); r.setScissorTest(true); r.setScissor(0, 0, 1, 1); r.render(s.scene, s.camera); await breath(); if (this.gone) return;
    }
    this.size = new ResizeObserver(() => this.layout()); this.size.observe(this.grid);
    this.look = new IntersectionObserver(([x]) => { this.seen = x.isIntersecting; this.share = x.intersectionRatio; if (this.seen) { this.place(); this.wake(); } }, { rootMargin: "80px", threshold: [0, 0.2, 0.45, 0.7] }); this.look.observe(this.grid);
    window.addEventListener("pointermove", this.onMove, { passive: true }); window.addEventListener("scroll", this.onScroll, { passive: true });
    this.layout();
  }

  picture(view: ImageBitmap, first: number) { const t = pictureTexture(this.renderer, view); this.fit.picture(t, view.width / view.height); this.fit.first = first; this.freeOwn(); this.own = t; this.wake(); }
  private freeOwn() { if (this.own) { const im = this.own.image as ImageBitmap; this.own.dispose(); im.close?.(); this.own = null; } }
  bytes(n: number) { if (!this.fit) return; this.fit.bytes = n; this.wake(); }
  weight(i: number) { if (!this.fit) return; this.fit.put(i); this.wake(); }
  sizes(list: number[]) { this.formats.bytes = list; this.wake(); }
  /** A press on the balance: on a weight it says which one, anywhere else it rocks the plank. */
  press(clientX: number, clientY: number) {
    if (!this.fit) return -1;
    const r = this.els.fit.getBoundingClientRect(), x = (clientX - r.left - r.width / 2) / PX, y = (r.height / 2 - (clientY - r.top)) / PX;
    const hit = this.fit.weightAt(x, y); if (hit < 0) this.fit.kick(x); this.wake(); return hit;
  }

  private layout() {
    const g = this.grid.getBoundingClientRect(); const dpr = Math.min(window.devicePixelRatio || 1, 1.5); this.H = g.height; this.renderer.setPixelRatio(dpr); this.renderer.setSize(g.width, g.height, false);
    for (const [name, s] of Object.entries(this.sets) as [Card, Set][]) { const r = this.els[name].getBoundingClientRect(); s.unit = s === this.fit ? PX : PX * Math.min(1, r.width / 239); s.w = r.width / s.unit; s.h = r.height / s.unit; s.left = r.left - g.left; s.top = r.top - g.top; if (s === this.fit) this.fit.footTop = (this.els.fit.parentElement!.querySelector(".ldc-fit-foot") as HTMLElement).offsetTop; s.resize(); }
    this.place(); this.wake();
  }
  /** Which cards are on screen: a card comes to life when a third of it can be seen. */
  private place() { for (const [name, s] of Object.entries(this.sets) as [Card, Set][]) { const r = this.els[name].getBoundingClientRect(); s.on = r.bottom > -20 && r.top < innerHeight + 20; if (r.top < innerHeight - r.height * 0.3 && r.bottom > 0) s.enter.t = 1; } }
  private point(ev: PointerEvent) {
    if (!this.seen || ev.pointerType === "touch") return;
    for (const [name, s] of Object.entries(this.sets) as [Card, Set][]) { const card = this.els[name].closest(".ld-card")!.getBoundingClientRect(), r = this.els[name].getBoundingClientRect(); const inside = ev.clientX > card.left && ev.clientX < card.right && ev.clientY > card.top && ev.clientY < card.bottom; if (inside) { s.px.t = (ev.clientX - r.left - r.width / 2) / s.unit; s.py.t = (r.height / 2 - (ev.clientY - r.top)) / s.unit; if (s.near.x < 0.02) { s.px.x = s.px.t; s.py.x = s.py.t; } } if (s.near.t !== Number(inside) || inside) this.wake(); s.near.t = inside ? 1 : 0; }
  }
  private wake() { this.until = performance.now() + 700; if (!this.raf && !this.gone && this.seen) { this.last = performance.now(); this.raf = requestAnimationFrame(this.frame); } }
  private frame = (now: number) => {
    this.raf = 0; if (this.gone || !this.seen || document.hidden) return; const live = Object.values(this.sets).filter((s) => s.on); const quiet = now > this.until && !live.some((s) => s.busy);
    if (!(quiet && this.calm)) this.raf = requestAnimationFrame(this.frame); this.tick++; if (quiet ? this.tick % 3 : this.share < 0.45 && this.tick % 2) return;
    const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now; const n = this.calm ? 40 : Math.max(1, Math.ceil(dt / 0.009)); const one = this.calm ? 0.012 : dt / n; if (!this.calm) this.time += dt;
    const r = this.renderer; if (this.fit.on && (this.tick % 3 === 0 || this.tick < 5)) this.fit.bake(r); r.setScissorTest(false); r.clear();
    r.setScissorTest(true);
    for (const s of live) { for (let i = 0; i < n; i++) { s.base(one); s.step(one, this.time); } s.pose(this.time); const w = s.w * s.unit, h = s.h * s.unit, y = this.H - s.top - h; r.setViewport(s.left, y, w, h); r.setScissor(s.left, y, w, h); r.render(s.scene, s.camera); }
  };
  dispose() {
    this.gone = true; cancelAnimationFrame(this.raf); this.size?.disconnect(); this.look?.disconnect(); window.removeEventListener("pointermove", this.onMove); window.removeEventListener("scroll", this.onScroll);
    Object.values(this.sets).forEach((s) => s.dispose()); this.trash.forEach((x) => x.dispose()); this.freeOwn(); this.renderer.dispose(); this.renderer.forceContextLoss(); this.renderer.domElement.remove();
  }
}

function sleeves(font: string) {
  const c = document.createElement("canvas"); c.width = 1536; c.height = 512; const d = c.getContext("2d")!;
  [["PNG", "#123c2e", "#fbe8c9", "#f2552c"], ["JPG", "#1a1614", "#fbe8c9", "#f2552c"], ["WebP", "#fbeed6", "#dd4119", "#123c2e"]].forEach(([name, bg, ink, dot], i) => {
    d.save(); d.translate(i * 512, 0); d.fillStyle = bg; d.fillRect(0, 0, 512, 512); d.fillStyle = dot; d.beginPath(); d.arc(430, 432, 34, 0, TAU); d.fill(); d.fillStyle = ink; d.font = `400 ${name === "WebP" ? 112 : 122}px ${font}`; d.letterSpacing = "-5px"; d.fillText(name, 30, 124); d.restore();
  });
  return c;
}
function leaves(picture: ImageBitmap, font: string) {
  const c = document.createElement("canvas"); c.width = 2048; c.height = 710; const d = c.getContext("2d")!; const w = picture.width, h = picture.height; d.imageSmoothingQuality = "high";
  const cuts = [[0.46, 0.30, 0.44], [0.0, 0.0, 0.36], [0.54, 0.05, 0.42], [0.14, 0.52, 0.34]];
  cuts.forEach(([x, y, k], i) => {
    d.save(); d.translate(i * 512, 0); d.fillStyle = "#fbf2e2"; d.fillRect(0, 0, 512, 710); const pw = k * w, ph = Math.min(pw * 0.96, h * (1 - y)); d.drawImage(picture, x * w, y * h, ph / 0.96, ph, 44, 44, 424, 407);
    d.fillStyle = "#d9c9ad"; [500, 540, 580].forEach((yy, j) => { d.beginPath(); d.roundRect(44, yy, [424, 380, 250][j], 13, 6); d.fill(); });
    if (i === 3) { d.fillStyle = "#f2552c"; d.beginPath(); d.roundRect(284, 566, 196, 108, 54); d.fill(); d.fillStyle = "#12100f"; d.font = `600 64px ${font}`; d.letterSpacing = "-1px"; d.fillText("PDF", 318, 643); }
    d.restore();
  });
  return c;
}
